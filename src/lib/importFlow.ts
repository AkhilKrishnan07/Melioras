// Interactive /import — a review-before-commit flow with pick + edit stages:
//   1. fuzzy search → pick the right character from a dropdown (typo-tolerant);
//   2. pick a portrait, choose ONE OR MORE rarities, optionally edit the
//      name/series/slug/source links, then Confirm & Add.
// State lives in the ImportDraft table (candidate list + gallery can't fit a
// 100-char button customId — same reason /trade uses a table). Nothing is
// written until the admin clicks ✅ Confirm & Add.
// customIds: imp:pick:<id> (char select) | imp:rar:<id> (rarity multi-select) |
//            imp:nav:<id>:<p|n> | imp:add:<id> | imp:edit:<id> |
//            imp:back:<id> | imp:cancel:<id> | impm:<id> (edit modal) |
//            imp:queue:<id> (stage to a release batch instead of going live) |
//            imp:bat:<id> (batch select) | imp:gal:<id> (back to preview) |
//            impb:<id> (new-batch-name modal)
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  ModalBuilder,
  ModalSubmitInteraction,
  StringSelectMenuBuilder,
  StringSelectMenuInteraction,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import type { ImportDraft } from '@prisma/client';
import { logAdminAction } from './adminAudit';
import {
  buildGallery,
  CharacterCandidate,
  CharacterSeed,
  commitCharacter,
  CommitCharacterInput,
  downloadImage,
  normalizeRarities,
  searchCharacterCandidates,
  slugify,
} from './characterImport';
import { registerCharacterInDb } from './characterRegistry';
import type { ImportSourceKey } from './importSources';
import { prisma } from './db';
import { createBatch, formatInstant, listBatches, queueCardToBatch } from './releaseQueue';
import { renderCard, renderDropRow } from './render';
import { RARITIES, rarityInfo } from './rarity';

const IMG = 'preview.png';
const trunc = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

function candidates(draft: ImportDraft): CharacterCandidate[] {
  return JSON.parse(draft.candidates) as CharacterCandidate[];
}
function chosenCandidate(draft: ImportDraft): CharacterCandidate | null {
  const list = candidates(draft);
  return draft.chosen >= 0 && draft.chosen < list.length ? list[draft.chosen] : null;
}

/** The chosen rarities, primary first (the command's rarity leads if selected). */
function chosenRarities(draft: ImportDraft): string[] {
  let sel: string[] = [];
  try {
    sel = JSON.parse(draft.rarities || '[]');
  } catch {
    /* fall through to default */
  }
  const set = normalizeRarities(sel.length ? sel : [draft.rarity]);
  const primary = set.includes(draft.rarity) ? draft.rarity : set[0];
  const rest = Object.keys(RARITIES).filter((r) => set.includes(r) && r !== primary);
  return [primary, ...rest];
}

function seedFor(draft: ImportDraft, c: CharacterCandidate): CharacterSeed {
  return { slug: draft.slug || slugify(c.name), name: c.name, series: c.series, rarity: chosenRarities(draft)[0] };
}

function commitInput(draft: ImportDraft, c: CharacterCandidate, imageUrl: string): CommitCharacterInput {
  return {
    slug: draft.slug || slugify(c.name),
    name: c.name,
    series: c.series,
    sourceUrl: draft.sourceUrl || c.sourceUrl,
    seriesUrl: draft.seriesUrl || c.seriesUrl,
    malId: c.malId,
    anilistId: c.anilistId,
    rarities: chosenRarities(draft),
    imageUrl,
  };
}

/** Markdown source links line (character bio · series), or '' when neither is known. */
function linksLine(sourceUrl: string, seriesUrl: string): string {
  const parts: string[] = [];
  if (sourceUrl) parts.push(`[Character bio](${sourceUrl})`);
  if (seriesUrl) parts.push(`[Series](${seriesUrl})`);
  return parts.join(' · ');
}

// --- Stage 1: pick a character -------------------------------------------------

function candidateMessage(draft: ImportDraft): { embeds: EmbedBuilder[]; components: ActionRowBuilder<StringSelectMenuBuilder | ButtonBuilder>[]; files: AttachmentBuilder[] } {
  const list = candidates(draft);
  const info = rarityInfo(draft.rarity);
  const lines = list
    .slice(0, 10)
    .map((c, i) => `**${i + 1}.** ${c.name} — *${c.series}*${c.seriesMatch ? ' ✓' : ''} \`${c.source}\``)
    .join('\n');

  const embed = new EmbedBuilder()
    .setTitle(`🔎 Import: pick a character`)
    .setDescription(
      `Search for **${draft.character}** / **${draft.series}** found **${list.length}** match(es).\n` +
        `Pick the right one from the menu — mistyped or wrong-series names still show close options.\n\n${lines}`,
    )
    .setColor(info.color)
    .setFooter({ text: `Rarity ${info.short} · nothing is added until you confirm` });

  const menu = new StringSelectMenuBuilder()
    .setCustomId(`imp:pick:${draft.id}`)
    .setPlaceholder('Select a character…')
    .addOptions(
      list.map((c, i) => ({
        label: trunc(`${c.name}`, 100),
        description: trunc(`${c.series} · ${c.source}${c.seriesMatch ? ' · series match' : ''}`, 100),
        value: String(i),
      })),
    );

  return {
    embeds: [embed],
    components: [
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu),
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(`imp:cancel:${draft.id}`).setLabel('Cancel').setEmoji('❌').setStyle(ButtonStyle.Danger),
      ),
    ],
    files: [],
  };
}

// --- Stage 2: pick a portrait + rarities, optionally edit, then confirm --------

async function renderSelected(draft: ImportDraft, c: CharacterCandidate): Promise<AttachmentBuilder> {
  const images: string[] = JSON.parse(draft.images);
  let art: Buffer | undefined;
  try {
    art = (await downloadImage(images[draft.index])).buffer;
  } catch {
    art = undefined; // dead URL — fall back to procedural art rather than fail
  }
  const seed = seedFor(draft, c);
  const rarities = chosenRarities(draft);
  // One image showing the chosen portrait across EVERY selected rarity, so the
  // admin sees exactly the variants that will be created.
  const png =
    rarities.length > 1
      ? await renderDropRow(rarities.map((r) => ({ slug: seed.slug, name: seed.name, series: seed.series, rarity: r, printNumber: 1, condition: 'mint', art })))
      : await renderCard({ ...seed, printNumber: 1, condition: 'mint', art });
  return new AttachmentBuilder(png, { name: IMG });
}

function rarityMenu(draft: ImportDraft): StringSelectMenuBuilder {
  const selected = new Set(chosenRarities(draft));
  return new StringSelectMenuBuilder()
    .setCustomId(`imp:rar:${draft.id}`)
    .setPlaceholder('Rarities to add…')
    .setMinValues(1)
    .setMaxValues(Object.keys(RARITIES).length)
    .addOptions(
      Object.values(RARITIES).map((r) => ({
        label: r.label,
        value: r.key,
        emoji: r.emoji,
        default: selected.has(r.key),
      })),
    );
}

async function galleryMessage(draft: ImportDraft, c: CharacterCandidate): Promise<{ embeds: EmbedBuilder[]; files: AttachmentBuilder[]; components: ActionRowBuilder<StringSelectMenuBuilder | ButtonBuilder>[] }> {
  const images: string[] = JSON.parse(draft.images);
  const rarities = chosenRarities(draft);
  const info = rarityInfo(rarities[0]);
  const seed = seedFor(draft, c);
  const multi = images.length > 1;
  const sourceUrl = draft.sourceUrl || c.sourceUrl || '';
  const seriesUrl = draft.seriesUrl || c.seriesUrl || '';
  const links = linksLine(sourceUrl, seriesUrl);

  const embed = new EmbedBuilder()
    .setTitle(`${info.emoji} Confirm import: ${seed.name}`)
    .setDescription(
      `**${seed.series}**` +
        (c.nativeName ? ` · ${c.nativeName}` : '') +
        (links ? `\n${links}` : '') +
        (c.description ? `\n\n${c.description.split('\n')[0].slice(0, 260)}` : ''),
    )
    .addFields(
      { name: 'Slug', value: `\`${seed.slug}\``, inline: true },
      { name: `Rarit${rarities.length === 1 ? 'y' : 'ies'}`, value: rarities.map((r) => rarityInfo(r).short).join(', '), inline: true },
      { name: 'Portrait', value: `${draft.index + 1} / ${images.length}`, inline: true },
      ...(draft.sourceNote ? [{ name: 'Gallery', value: draft.sourceNote }] : []),
    )
    .setColor(info.color)
    .setImage(`attachment://${IMG}`)
    .setFooter({ text: multi ? '◀ ▶ browse portraits · ✅ Confirm & Add goes live · 📦 Queue stages it' : 'Pick rarities · ✅ Confirm & Add goes live · 📦 Queue stages it' });

  return {
    embeds: [embed],
    files: [await renderSelected(draft, c)],
    components: [
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(rarityMenu(draft)),
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(`imp:nav:${draft.id}:p`).setEmoji('◀').setStyle(ButtonStyle.Secondary).setDisabled(!multi),
        new ButtonBuilder().setCustomId(`imp:nav:${draft.id}:n`).setEmoji('▶').setStyle(ButtonStyle.Secondary).setDisabled(!multi),
      ),
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(`imp:add:${draft.id}`).setLabel('Confirm & Add').setEmoji('✅').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`imp:queue:${draft.id}`).setLabel('Queue to batch').setEmoji('📦').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`imp:edit:${draft.id}`).setLabel('Edit details').setEmoji('✏️').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`imp:back:${draft.id}`).setLabel('Back').setEmoji('↩️').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`imp:cancel:${draft.id}`).setLabel('Cancel').setEmoji('❌').setStyle(ButtonStyle.Danger),
      ),
    ],
  };
}

// --- Queue-to-batch fork (staged release instead of instant live add) ----------

async function batchPickMessage(draft: ImportDraft, c: CharacterCandidate): Promise<{ embeds: EmbedBuilder[]; components: ActionRowBuilder<StringSelectMenuBuilder | ButtonBuilder>[]; files: AttachmentBuilder[] }> {
  const batches = await listBatches({ openOnly: true });
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`imp:bat:${draft.id}`)
    .setPlaceholder('Queue to which batch?')
    .addOptions([
      { label: '＋ New batch…', value: 'new', description: 'Create a batch and queue this card to it' },
      ...batches.slice(0, 24).map((b) => ({
        label: trunc(b.name, 100),
        value: b.id,
        description: trunc(`${b._count.cards} card(s) · ${b.status}${b.scheduledAt ? ` · ${formatInstant(b.scheduledAt)}` : ''}`, 100),
      })),
    ]);
  const embed = new EmbedBuilder()
    .setTitle(`📦 Queue ${c.name} to a batch`)
    .setDescription('Staged cards stay completely hidden — no drops, pulls, or lookup — until their batch is released with `/release`.')
    .setColor(0xf5a623);
  return {
    embeds: [embed],
    components: [
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu),
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(`imp:gal:${draft.id}`).setLabel('Back to preview').setEmoji('↩️').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`imp:cancel:${draft.id}`).setLabel('Cancel').setEmoji('❌').setStyle(ButtonStyle.Danger),
      ),
    ],
    files: [],
  };
}

function batchNameModal(draft: ImportDraft): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(`impb:${draft.id}`)
    .setTitle('New release batch')
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder().setCustomId('name').setLabel('Batch name').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(60),
      ),
    );
}

/** Stage the draft's card into a batch and close out the wizard. */
async function completeQueue(
  interaction: StringSelectMenuInteraction | ModalSubmitInteraction,
  draft: ImportDraft,
  c: CharacterCandidate,
  batchId: string,
): Promise<void> {
  const images: string[] = JSON.parse(draft.images);
  const input = commitInput(draft, c, images[draft.index]);
  const reply = await queueCardToBatch(interaction.user.id, batchId, input);
  if (!reply.ok) {
    await interaction.editReply({ content: `✗ ${reply.message}`, embeds: [], components: [], files: [], attachments: [] });
    return;
  }
  const file = await renderSelected(draft, c); // preview BEFORE the draft is deleted
  await prisma.importDraft.delete({ where: { id: draft.id } }).catch(() => {});
  const info = rarityInfo(input.rarities[0]);
  const embed = new EmbedBuilder()
    .setTitle(`📦 Queued: ${input.name}`)
    .setDescription(
      reply.message +
        (reply.warning ? `\n⚠️ ${reply.warning}` : '') +
        '\n\nNot live yet — it goes live when the batch is released (`/release now` or a schedule).',
    )
    .setColor(info.color)
    .setImage(`attachment://${IMG}`);
  await interaction.editReply({ embeds: [embed], files: [file], components: [], attachments: [] });
}

/** Load the gallery for the chosen candidate and store it on the draft. */
async function selectCandidate(draft: ImportDraft, index: number): Promise<ImportDraft> {
  const c = candidates(draft)[index];
  const { images, note } = await buildGallery(c.image, c.name, c.series, c.source);
  // An admin-attached portrait leads the gallery so it's the default pick.
  const gallery = draft.uploadUrl ? [draft.uploadUrl, ...images.filter((u) => u !== draft.uploadUrl)] : images;
  const galleryNote = draft.uploadUrl ? `Your upload + ${note}` : note;
  return prisma.importDraft.update({
    where: { id: draft.id },
    data: {
      chosen: index,
      images: JSON.stringify(gallery),
      index: 0,
      sourceNote: galleryNote,
      name: c.name,
      nativeName: c.nativeName,
      description: c.description,
      sourceUrl: c.sourceUrl ?? '',
      seriesUrl: c.seriesUrl ?? '',
      rarities: JSON.stringify([draft.rarity]),
    },
  });
}

// --- Entry points --------------------------------------------------------------

export async function startImport(
  interaction: ChatInputCommandInteraction,
  opts: { character: string; series: string; rarity: string; slug?: string; uploadUrl?: string; source?: ImportSourceKey },
): Promise<void> {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    const found = await searchCharacterCandidates(opts);
    const draft = await prisma.importDraft.create({
      data: {
        requesterId: interaction.user.id,
        character: opts.character,
        series: opts.series,
        rarity: opts.rarity,
        slug: opts.slug ? slugify(opts.slug) : '',
        candidates: JSON.stringify(found),
        chosen: -1,
        uploadUrl: opts.uploadUrl ?? '',
      },
    });
    await interaction.editReply(candidateMessage(draft));
  } catch (err) {
    await interaction.editReply({ content: `✗ Search failed: ${err instanceof Error ? err.message : String(err)}` });
  }
}

async function loadDraft(interaction: ButtonInteraction | StringSelectMenuInteraction | ModalSubmitInteraction, draftId: string): Promise<ImportDraft | null> {
  const draft = await prisma.importDraft.findUnique({ where: { id: draftId } });
  if (!draft) {
    if (!interaction.isModalSubmit()) {
      await interaction.update({ content: '⌛ This import expired. Run `/import` again.', embeds: [], components: [], files: [], attachments: [] }).catch(() => {});
    }
    return null;
  }
  if (draft.requesterId !== interaction.user.id) {
    await interaction.reply({ content: '🔒 Only the admin who started this import can act on it.', flags: MessageFlags.Ephemeral });
    return null;
  }
  return draft;
}

/** Select-menu routing (imp:pick = character, imp:rar = rarities). */
export async function handleImportSelect(interaction: StringSelectMenuInteraction, parts: string[]): Promise<void> {
  const [kind, draftId] = parts;
  const draft = await loadDraft(interaction, draftId);
  if (!draft) return;

  if (kind === 'pick') {
    await interaction.deferUpdate();
    const index = Number.parseInt(interaction.values[0], 10);
    const updated = await selectCandidate(draft, index);
    const c = chosenCandidate(updated);
    if (c) await interaction.editReply({ ...(await galleryMessage(updated, c)), attachments: [] });
    return;
  }

  if (kind === 'rar') {
    await interaction.deferUpdate();
    const rarities = normalizeRarities(interaction.values);
    const updated = await prisma.importDraft.update({ where: { id: draftId }, data: { rarities: JSON.stringify(rarities) } });
    const c = chosenCandidate(updated);
    if (c) await interaction.editReply({ ...(await galleryMessage(updated, c)), attachments: [] });
    return;
  }

  if (kind === 'bat') {
    const c = chosenCandidate(draft);
    if (!c) return;
    if (interaction.values[0] === 'new') {
      // showModal must be the FIRST response — no deferUpdate before it.
      await interaction.showModal(batchNameModal(draft));
      return;
    }
    await interaction.deferUpdate();
    await completeQueue(interaction, draft, c, interaction.values[0]);
  }
}

/** imp: buttons — browse portraits, edit details, confirm, go back, or cancel. */
export async function handleImportButton(interaction: ButtonInteraction, parts: string[]): Promise<void> {
  const [action, draftId, dir] = parts;

  // Edit opens a modal — must be the FIRST response, so handle before loadDraft's
  // ownership check re-fetches (still cheap; showModal can't follow deferUpdate).
  if (action === 'edit') {
    const draft = await loadDraft(interaction, draftId);
    if (!draft) return;
    const c = chosenCandidate(draft);
    if (!c) {
      await interaction.reply({ content: 'Pick a character first.', flags: MessageFlags.Ephemeral });
      return;
    }
    await interaction.showModal(editModal(draft, c));
    return;
  }

  const draft = await loadDraft(interaction, draftId);
  if (!draft) return;

  if (action === 'cancel') {
    await interaction.deferUpdate();
    await prisma.importDraft.delete({ where: { id: draftId } }).catch(() => {});
    await interaction.editReply({ content: '❌ Import cancelled — nothing was added.', embeds: [], components: [], files: [], attachments: [] });
    return;
  }

  if (action === 'back') {
    await interaction.deferUpdate();
    const reset = await prisma.importDraft.update({ where: { id: draftId }, data: { chosen: -1, images: '[]', index: 0, sourceNote: '', rarities: '' } });
    await interaction.editReply({ ...candidateMessage(reset), attachments: [] });
    return;
  }

  const c = chosenCandidate(draft);
  if (!c) {
    // No character chosen yet — nothing to nav/add. Re-render the list.
    await interaction.update(candidateMessage(draft)).catch(() => {});
    return;
  }

  if (action === 'nav') {
    await interaction.deferUpdate();
    const images: string[] = JSON.parse(draft.images);
    const index = dir === 'n' ? (draft.index + 1) % images.length : (draft.index - 1 + images.length) % images.length;
    const updated = await prisma.importDraft.update({ where: { id: draftId }, data: { index } });
    await interaction.editReply({ ...(await galleryMessage(updated, c)), attachments: [] });
    return;
  }

  if (action === 'queue') {
    await interaction.deferUpdate();
    await interaction.editReply({ ...(await batchPickMessage(draft, c)), attachments: [] });
    return;
  }

  if (action === 'gal') {
    await interaction.deferUpdate();
    await interaction.editReply({ ...(await galleryMessage(draft, c)), attachments: [] });
    return;
  }

  if (action === 'add') {
    await interaction.deferUpdate();
    const images: string[] = JSON.parse(draft.images);
    const input = commitInput(draft, c, images[draft.index]);
    await commitCharacter(input);
    const { variants } = await registerCharacterInDb(input);
    await prisma.importDraft.delete({ where: { id: draftId } }).catch(() => {});
    await logAdminAction(interaction.user.id, 'character.import', `${input.name} (${input.series}) [${input.rarities.join(', ')}]`);

    const info = rarityInfo(input.rarities[0]);
    const png = await renderCard({ slug: input.slug, name: input.name, series: input.series, rarity: input.rarities[0], printNumber: 1, condition: 'mint' });
    const rarityList = input.rarities.map((r) => rarityInfo(r).short).join(', ');
    const newCount = variants.filter((v) => v.isNew).length;
    const embed = new EmbedBuilder()
      .setTitle(`${info.emoji} Added: ${input.name}`)
      .setDescription(
        `**${input.series}**` +
          (linksLine(input.sourceUrl ?? '', input.seriesUrl ?? '') ? `\n${linksLine(input.sourceUrl ?? '', input.seriesUrl ?? '')}` : '') +
          `\nNow live in the card pool — ${variants.length === 1 ? 'it' : 'they'} can drop and be pulled.`,
      )
      .addFields(
        { name: 'Slug', value: `\`${input.slug}\``, inline: true },
        { name: `Rarit${input.rarities.length === 1 ? 'y' : 'ies'}`, value: rarityList, inline: true },
        { name: 'Variants', value: `${variants.length} (${newCount} new)`, inline: true },
      )
      .setColor(info.color)
      .setImage(`attachment://${IMG}`);
    await interaction.editReply({ embeds: [embed], files: [new AttachmentBuilder(png, { name: IMG })], components: [], attachments: [] });
  }
}

// --- Edit-details modal (impm:<id>) --------------------------------------------

function editModal(draft: ImportDraft, c: CharacterCandidate): ModalBuilder {
  const field = (id: string, label: string, value: string, required = false) =>
    new ActionRowBuilder<TextInputBuilder>().addComponents(
      new TextInputBuilder()
        .setCustomId(id)
        .setLabel(label)
        .setStyle(TextInputStyle.Short)
        .setRequired(required)
        .setValue(value.slice(0, 100)),
    );
  return new ModalBuilder()
    .setCustomId(`impm:${draft.id}`)
    .setTitle('Edit card details')
    .addComponents(
      field('name', 'Character name', c.name, true),
      field('series', 'Series', c.series, true),
      field('slug', 'Slug (blank = auto)', draft.slug),
      field('sourceUrl', 'Character link', draft.sourceUrl || c.sourceUrl || ''),
      field('seriesUrl', 'Series link', draft.seriesUrl || c.seriesUrl || ''),
    );
}

/** impb:<draftId> — new-batch-name modal from the queue fork. */
export async function handleImportBatchModal(interaction: ModalSubmitInteraction): Promise<void> {
  const draftId = interaction.customId.split(':')[1];
  const draft = await loadDraft(interaction, draftId);
  if (!draft) {
    await interaction.reply({ content: '⌛ This import expired. Run `/import` again.', flags: MessageFlags.Ephemeral }).catch(() => {});
    return;
  }
  await interaction.deferUpdate();
  const c = chosenCandidate(draft);
  if (!c) return;
  const created = await createBatch(interaction.user.id, interaction.fields.getTextInputValue('name'));
  if (!created.ok || !created.batchId) {
    await interaction.editReply({ content: `✗ ${created.message}`, embeds: [], components: [], files: [], attachments: [] });
    return;
  }
  await completeQueue(interaction, draft, c, created.batchId);
}

export async function handleImportModal(interaction: ModalSubmitInteraction): Promise<void> {
  const draftId = interaction.customId.split(':')[1];
  const draft = await loadDraft(interaction, draftId);
  if (!draft) {
    await interaction.reply({ content: '⌛ This import expired. Run `/import` again.', flags: MessageFlags.Ephemeral }).catch(() => {});
    return;
  }
  await interaction.deferUpdate();

  const list = candidates(draft);
  const c = draft.chosen >= 0 ? list[draft.chosen] : null;
  if (!c) return;

  const name = (interaction.fields.getTextInputValue('name') || c.name).trim();
  const series = (interaction.fields.getTextInputValue('series') || c.series).trim();
  const slugRaw = interaction.fields.getTextInputValue('slug').trim();
  const sourceUrl = interaction.fields.getTextInputValue('sourceUrl').trim();
  const seriesUrl = interaction.fields.getTextInputValue('seriesUrl').trim();

  // Edits ride back into the chosen candidate so seedFor/commitInput see them.
  list[draft.chosen] = { ...c, name, series };
  const updated = await prisma.importDraft.update({
    where: { id: draftId },
    data: {
      candidates: JSON.stringify(list),
      name,
      slug: slugRaw ? slugify(slugRaw) : draft.slug,
      sourceUrl,
      seriesUrl,
    },
  });
  await interaction.editReply({ ...(await galleryMessage(updated, list[draft.chosen])), attachments: [] });
}
