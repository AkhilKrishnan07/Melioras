// /release — admin management of staged card batches (lib/releaseQueue.ts).
// Queueing cards happens in the /import wizard (📦 Queue to batch); this
// command creates/inspects batches and fires or schedules the release itself.
import {
  AttachmentBuilder,
  ChannelType,
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import { isBotAdmin } from '../config';
import {
  cancelBatch,
  createBatch,
  formatInstant,
  getBatch,
  listBatches,
  parseScheduleInput,
  releaseBatchNow,
  removeCardFromBatch,
  renderStagedBatch,
  scheduleBatch,
  ScheduleTz,
  setAnnounceChannel,
} from '../lib/releaseQueue';
import { rarityInfo } from '../lib/rarity';
import type { Command } from './types';

const STATUS_EMOJI: Record<string, string> = {
  pending: '📦',
  scheduled: '⏰',
  releasing: '🚀',
  released: '✅',
  cancelled: '🗑️',
};

const batchOption = (required = true) => (opt: import('discord.js').SlashCommandStringOption) =>
  opt.setName('batch').setDescription('Batch (start typing its name)').setRequired(required).setAutocomplete(true);

export const release: Command = {
  data: new SlashCommandBuilder()
    .setName('release')
    .setDescription('Manage staged card release batches (bot admins only)')
    .setContexts(InteractionContextType.Guild, InteractionContextType.BotDM)
    .addSubcommand((sub) => sub.setName('list').setDescription('List release batches'))
    .addSubcommand((sub) =>
      sub
        .setName('create')
        .setDescription('Create an empty batch (queue cards to it via /import)')
        .addStringOption((opt) => opt.setName('name').setDescription('Batch name, e.g. "Summer Event 2026"').setRequired(true).setMaxLength(60)),
    )
    .addSubcommand((sub) =>
      sub.setName('view').setDescription("Show a batch's queued cards and settings").addStringOption(batchOption()),
    )
    .addSubcommand((sub) =>
      sub
        .setName('now')
        .setDescription('Release a batch IMMEDIATELY — its cards go live in the pool')
        .addStringOption(batchOption())
        .addBooleanOption((opt) => opt.setName('confirm').setDescription('Set to True to confirm — releasing cannot be undone').setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName('schedule')
        .setDescription('Schedule a batch to release automatically at a time')
        .addStringOption(batchOption())
        .addStringOption((opt) => opt.setName('when').setDescription('e.g. 2026-09-01 18:00').setRequired(true))
        .addStringOption((opt) =>
          opt
            .setName('tz')
            .setDescription('Timezone of that time (default: PT, same as daily resets)')
            .addChoices({ name: 'PT (PST/PDT)', value: 'pt' }, { name: 'UTC', value: 'utc' }),
        ),
    )
    .addSubcommand((sub) =>
      sub.setName('unschedule').setDescription('Clear a scheduled release (batch goes back to pending)').addStringOption(batchOption()),
    )
    .addSubcommand((sub) =>
      sub.setName('cancel').setDescription('Cancel a batch — its queued cards will never go live').addStringOption(batchOption()),
    )
    .addSubcommand((sub) =>
      sub
        .setName('removecard')
        .setDescription('Remove one queued card from a batch')
        .addStringOption(batchOption())
        .addStringOption((opt) => opt.setName('slug').setDescription('Card slug (shown in /release view)').setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName('announce')
        .setDescription('Set (or clear) the channel that gets a release announcement')
        .addStringOption(batchOption())
        .addChannelOption((opt) =>
          opt
            .setName('channel')
            .setDescription('Where to announce — leave empty to clear (silent release)')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
        ),
    ),

  async autocomplete(interaction) {
    if (!isBotAdmin(interaction.user.id)) {
      await interaction.respond([]);
      return;
    }
    const query = interaction.options.getFocused().toLowerCase();
    const batches = await listBatches({ openOnly: true });
    await interaction.respond(
      batches
        .filter((b) => !query || b.name.toLowerCase().includes(query))
        .slice(0, 25)
        .map((b) => ({
          name: `${b.name} — ${b._count.cards} card(s), ${b.status}`.slice(0, 100),
          value: b.id,
        })),
    );
  },

  async execute(interaction) {
    if (!isBotAdmin(interaction.user.id)) {
      await interaction.reply({ content: '🔒 /release is restricted to bot admins.', flags: MessageFlags.Ephemeral });
      return;
    }
    const sub = interaction.options.getSubcommand();
    const actorId = interaction.user.id;

    if (sub === 'list') {
      const batches = await listBatches({ limit: 20 });
      if (batches.length === 0) {
        await interaction.reply({ content: '📦 No batches yet — `/release create` one, then queue cards via `/import`.', flags: MessageFlags.Ephemeral });
        return;
      }
      const lines = batches.map((b) => {
        const bits = [`${STATUS_EMOJI[b.status] ?? '📦'} **${b.name}** — ${b._count.cards} card(s), ${b.status}`];
        if (b.status === 'scheduled' && b.scheduledAt) bits.push(`releases ${formatInstant(b.scheduledAt)}`);
        if (b.status === 'released' && b.releasedAt) bits.push(`released ${formatInstant(b.releasedAt)}`);
        return bits.join(' · ');
      });
      await interaction.reply({
        embeds: [new EmbedBuilder().setTitle('📦 Release batches').setDescription(lines.join('\n')).setColor(0xf5a623)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (sub === 'create') {
      const reply = await createBatch(actorId, interaction.options.getString('name', true));
      await interaction.reply({
        content: reply.ok ? `${reply.message} Queue cards to it with \`/import\` → 📦 Queue to batch.` : `✗ ${reply.message}`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const batchId = interaction.options.getString('batch', true);

    if (sub === 'view') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const batch = await getBatch(batchId);
      if (!batch) {
        await interaction.editReply('✗ No such batch.');
        return;
      }
      const cardLines = batch.cards.map((c) => {
        const rarities = (JSON.parse(c.rarities) as string[]).map((r) => rarityInfo(r).short).join(', ');
        const state = c.releasedAt ? '✅' : c.error ? `⚠️ ${c.error.slice(0, 60)}` : '📦';
        return `${state} **${c.name}** (${rarities}) — *${c.series}* \`${c.slug}\``;
      });
      const embed = new EmbedBuilder()
        .setTitle(`${STATUS_EMOJI[batch.status] ?? '📦'} ${batch.name}`)
        .setDescription(cardLines.length ? cardLines.join('\n').slice(0, 3800) : '*No cards queued yet — use `/import` → 📦 Queue to batch.*')
        .addFields(
          { name: 'Status', value: batch.status, inline: true },
          { name: 'Cards', value: String(batch.cards.length), inline: true },
          {
            name: 'Release',
            value: batch.scheduledAt ? formatInstant(batch.scheduledAt) : batch.releasedAt ? formatInstant(batch.releasedAt) : 'not scheduled',
            inline: true,
          },
          { name: 'Announce', value: batch.announceChannelId ? `<#${batch.announceChannelId}>` : 'silent', inline: true },
        )
        .setColor(0xf5a623);
      const staged = batch.cards.filter((c) => c.imageB64);
      if (staged.length > 0) {
        const strip = await renderStagedBatch(staged);
        embed.setImage('attachment://batch.png');
        await interaction.editReply({ embeds: [embed], files: [new AttachmentBuilder(strip, { name: 'batch.png' })] });
      } else {
        await interaction.editReply({ embeds: [embed] });
      }
      return;
    }

    if (sub === 'now') {
      if (!interaction.options.getBoolean('confirm', true)) {
        await interaction.reply({ content: 'Set `confirm: True` to release — this cannot be undone.', flags: MessageFlags.Ephemeral });
        return;
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const reply = await releaseBatchNow(actorId, batchId);
      await interaction.editReply(reply.ok ? reply.message : `✗ ${reply.message}`);
      return;
    }

    if (sub === 'schedule') {
      const tz = (interaction.options.getString('tz') ?? 'pt') as ScheduleTz;
      const parsed = parseScheduleInput(interaction.options.getString('when', true), tz);
      if (!parsed.ok) {
        await interaction.reply({ content: `✗ ${parsed.message}`, flags: MessageFlags.Ephemeral });
        return;
      }
      const reply = await scheduleBatch(actorId, batchId, parsed.date);
      await interaction.reply({
        content: (reply.ok ? reply.message : `✗ ${reply.message}`) + (reply.warning ? `\n⚠️ ${reply.warning}` : ''),
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (sub === 'unschedule') {
      const reply = await scheduleBatch(actorId, batchId, null);
      await interaction.reply({ content: reply.ok ? reply.message : `✗ ${reply.message}`, flags: MessageFlags.Ephemeral });
      return;
    }

    if (sub === 'cancel') {
      const reply = await cancelBatch(actorId, batchId);
      await interaction.reply({ content: reply.ok ? reply.message : `✗ ${reply.message}`, flags: MessageFlags.Ephemeral });
      return;
    }

    if (sub === 'removecard') {
      const slug = interaction.options.getString('slug', true).toLowerCase().trim();
      const batch = await getBatch(batchId);
      const card = batch?.cards.find((c) => c.slug === slug);
      if (!card) {
        await interaction.reply({ content: `✗ No queued card with slug \`${slug}\` in that batch.`, flags: MessageFlags.Ephemeral });
        return;
      }
      const reply = await removeCardFromBatch(actorId, card.id);
      await interaction.reply({ content: reply.ok ? reply.message : `✗ ${reply.message}`, flags: MessageFlags.Ephemeral });
      return;
    }

    if (sub === 'announce') {
      const channel = interaction.options.getChannel('channel');
      const reply = await setAnnounceChannel(actorId, batchId, channel?.id ?? null);
      await interaction.reply({ content: reply.ok ? reply.message : `✗ ${reply.message}`, flags: MessageFlags.Ephemeral });
      return;
    }
  },
};
