// Interactive /import — a review-before-commit flow with two pick stages:
//   1. fuzzy search → pick the right character from a dropdown (typo-tolerant);
//   2. pick a portrait from that character's gallery → Confirm & Add.
// State lives in the ImportDraft table (candidate list + gallery can't fit a
// 100-char button customId — same reason /trade uses a table). Nothing is
// written until the admin clicks ✅ Confirm & Add.
// customIds: imp:pick:<id> (select) | imp:nav:<id>:<p|n> | imp:add:<id> |
//            imp:back:<id> | imp:cancel:<id>
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  StringSelectMenuBuilder,
  StringSelectMenuInteraction,
} from 'discord.js';
import type { ImportDraft } from '@prisma/client';
import { logAdminAction } from './adminAudit';
import { buildGallery, CharacterCandidate, CharacterSeed, commitCharacter, downloadImage, searchCharacterCandidates, slugify } from './characterImport';
import { prisma } from './db';
import { renderCard } from './render';
import { rarityInfo } from './rarity';

const IMG = 'preview.png';
const trunc = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

function candidates(draft: ImportDraft): CharacterCandidate[] {
  return JSON.parse(draft.candidates) as CharacterCandidate[];
}
function chosenCandidate(draft: ImportDraft): CharacterCandidate | null {
  const list = candidates(draft);
  return draft.chosen >= 0 && draft.chosen < list.length ? list[draft.chosen] : null;
}
function seedFor(draft: ImportDraft, c: CharacterCandidate): CharacterSeed {
  return { slug: draft.slug || slugify(c.name), name: c.name, series: c.series, rarity: draft.rarity };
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

// --- Stage 2: pick a portrait, then confirm ------------------------------------

async function renderSelected(draft: ImportDraft, c: CharacterCandidate): Promise<AttachmentBuilder> {
  const images: string[] = JSON.parse(draft.images);
  let art: Buffer | undefined;
  try {
    art = (await downloadImage(images[draft.index])).buffer;
  } catch {
    art = undefined; // dead URL — fall back to procedural art rather than fail
  }
  const seed = seedFor(draft, c);
  const png = await renderCard({ ...seed, printNumber: 1, condition: 'mint', art });
  return new AttachmentBuilder(png, { name: IMG });
}

async function galleryMessage(draft: ImportDraft, c: CharacterCandidate): Promise<{ embeds: EmbedBuilder[]; files: AttachmentBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] }> {
  const images: string[] = JSON.parse(draft.images);
  const info = rarityInfo(draft.rarity);
  const seed = seedFor(draft, c);
  const multi = images.length > 1;

  const embed = new EmbedBuilder()
    .setTitle(`${info.emoji} Confirm import: ${seed.name}`)
    .setDescription(
      `**${seed.series}** · ${info.label}` +
        (c.nativeName ? `\n${c.nativeName}` : '') +
        (c.description ? `\n\n${c.description.split('\n')[0].slice(0, 280)}` : ''),
    )
    .addFields(
      { name: 'Slug', value: `\`${seed.slug}\``, inline: true },
      { name: 'Rarity', value: info.short, inline: true },
      { name: 'Portrait', value: `${draft.index + 1} / ${images.length}`, inline: true },
      ...(draft.sourceNote ? [{ name: 'Gallery', value: draft.sourceNote }] : []),
    )
    .setColor(info.color)
    .setImage(`attachment://${IMG}`)
    .setFooter({ text: multi ? '◀ ▶ browse portraits · ✅ Confirm & Add commits it' : 'Not added yet — ✅ Confirm & Add commits it' });

  return {
    embeds: [embed],
    files: [await renderSelected(draft, c)],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(`imp:nav:${draft.id}:p`).setEmoji('◀').setStyle(ButtonStyle.Secondary).setDisabled(!multi),
        new ButtonBuilder().setCustomId(`imp:nav:${draft.id}:n`).setEmoji('▶').setStyle(ButtonStyle.Secondary).setDisabled(!multi),
      ),
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(`imp:add:${draft.id}`).setLabel('Confirm & Add').setEmoji('✅').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`imp:back:${draft.id}`).setLabel('Back').setEmoji('↩️').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`imp:cancel:${draft.id}`).setLabel('Cancel').setEmoji('❌').setStyle(ButtonStyle.Danger),
      ),
    ],
  };
}

/** Load the gallery for the chosen candidate and store it on the draft. */
async function selectCandidate(draft: ImportDraft, index: number): Promise<ImportDraft> {
  const c = candidates(draft)[index];
  const { images, note } = await buildGallery(c.image, c.name, c.series);
  return prisma.importDraft.update({
    where: { id: draft.id },
    data: { chosen: index, images: JSON.stringify(images), index: 0, sourceNote: note, name: c.name, nativeName: c.nativeName, description: c.description },
  });
}

// --- Entry points --------------------------------------------------------------

export async function startImport(interaction: ChatInputCommandInteraction, opts: { character: string; series: string; rarity: string; slug?: string }): Promise<void> {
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
      },
    });
    await interaction.editReply(candidateMessage(draft));
  } catch (err) {
    await interaction.editReply({ content: `✗ Search failed: ${err instanceof Error ? err.message : String(err)}` });
  }
}

async function loadDraft(interaction: ButtonInteraction | StringSelectMenuInteraction, draftId: string): Promise<ImportDraft | null> {
  const draft = await prisma.importDraft.findUnique({ where: { id: draftId } });
  if (!draft) {
    await interaction.update({ content: '⌛ This import expired. Run `/import` again.', embeds: [], components: [], files: [], attachments: [] }).catch(() => {});
    return null;
  }
  if (draft.requesterId !== interaction.user.id) {
    await interaction.reply({ content: '🔒 Only the admin who started this import can act on it.', flags: MessageFlags.Ephemeral });
    return null;
  }
  return draft;
}

/** Character-dropdown selection (imp:pick). */
export async function handleImportSelect(interaction: StringSelectMenuInteraction, parts: string[]): Promise<void> {
  const draft = await loadDraft(interaction, parts[1]);
  if (!draft) return;
  await interaction.deferUpdate();
  const index = Number.parseInt(interaction.values[0], 10);
  const updated = await selectCandidate(draft, index);
  const c = chosenCandidate(updated);
  if (c) await interaction.editReply(await galleryMessage(updated, c));
}

/** imp: buttons — browse portraits, confirm, go back to the list, or cancel. */
export async function handleImportButton(interaction: ButtonInteraction, parts: string[]): Promise<void> {
  const [action, draftId, dir] = parts;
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
    const reset = await prisma.importDraft.update({ where: { id: draftId }, data: { chosen: -1, images: '[]', index: 0, sourceNote: '' } });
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
    await interaction.editReply(await galleryMessage(updated, c));
    return;
  }

  if (action === 'add') {
    await interaction.deferUpdate();
    const images: string[] = JSON.parse(draft.images);
    const seed = seedFor(draft, c);
    await commitCharacter(seed, images[draft.index]);
    const def = await prisma.cardDefinition.upsert({
      where: { slug: seed.slug },
      update: { name: seed.name, series: seed.series, rarity: seed.rarity },
      create: seed,
    });
    await prisma.importDraft.delete({ where: { id: draftId } }).catch(() => {});
    await logAdminAction(interaction.user.id, 'character.import', `${seed.name} (${seed.series}) [${seed.rarity}]`);

    const info = rarityInfo(seed.rarity);
    const png = await renderCard({ ...seed, printNumber: def.totalPrints || 1, condition: 'mint' });
    const embed = new EmbedBuilder()
      .setTitle(`${info.emoji} Added: ${seed.name}`)
      .setDescription(`**${seed.series}** · ${info.label}\nNow live in the card pool — it can drop and be pulled.`)
      .addFields({ name: 'Slug', value: `\`${seed.slug}\``, inline: true }, { name: 'Rarity', value: info.short, inline: true })
      .setColor(info.color)
      .setImage(`attachment://${IMG}`);
    await interaction.editReply({ embeds: [embed], files: [new AttachmentBuilder(png, { name: IMG })], components: [], attachments: [] });
  }
}
