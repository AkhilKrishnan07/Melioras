import { EmbedBuilder, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { joinQueue, leaveQueue, marginWord, playerMatchHistory, queueStatus } from '../lib/matchmaking';
import { rankFor } from '../lib/rank';
import type { Command } from './types';

// Queue interactions only — the actual pairing/resolution happens in the
// shard-0 matchmaker ticker (lib/matchmaking.ts), and results are announced
// in the channel you queued from.
export const ranked: Command = {
  data: new SlashCommandBuilder()
    .setName('ranked')
    .setDescription('Ranked matchmaking — queue a card and get auto-matched vs a similar rank')
    .addSubcommand((sc) =>
      sc
        .setName('join')
        .setDescription('Enter the ranked queue with a card')
        .addStringOption((opt) =>
          opt.setName('code').setDescription('The card code to fight with, e.g. K7M2XA').setRequired(true),
        ),
    )
    .addSubcommand((sc) => sc.setName('leave').setDescription('Leave the ranked queue'))
    .addSubcommand((sc) => sc.setName('status').setDescription('Check your place in the ranked queue'))
    .addSubcommand((sc) =>
      sc
        .setName('history')
        .setDescription("A player's recent ranked matches")
        .addUserOption((opt) => opt.setName('user').setDescription('Whose history (default: you)')),
    ),
  async execute(interaction) {
    const sub = interaction.options.getSubcommand();

    if (sub === 'history') {
      const target = interaction.options.getUser('user') ?? interaction.user;
      const rows = await playerMatchHistory(target.id, 10);
      if (rows.length === 0) {
        await interaction.reply({
          content: `${target.id === interaction.user.id ? 'You have' : `<@${target.id}> has`} no ranked matches yet — queue up with /ranked join!`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      // Compact + public: opponent TIER at match time, never the MMR numbers.
      const lines = rows.map((r) => {
        const oppTier = rankFor(r.oppMmr);
        return `${r.won ? '✅ **W**' : '❌ L'} vs <@${r.opponentId}> (${oppTier.emoji} ${oppTier.name}) — ${marginWord(r.marginPct)} · <t:${Math.floor(r.createdAt.getTime() / 1000)}:R>`;
      });
      const wins = rows.filter((r) => r.won).length;
      await interaction.reply({
        embeds: [
          new EmbedBuilder()
            .setTitle(`📜 Ranked history — ${target.username}`)
            .setDescription(lines.join('\n'))
            .setColor(rankFor(rows[0].myMmr).color)
            .setFooter({ text: `Last ${rows.length} matches · ${wins}W ${rows.length - wins}L` }),
        ],
      });
      return;
    }

    if (sub === 'join') {
      if (!interaction.inGuild()) {
        await interaction.reply({ content: 'Ranked queueing only works in a server.', flags: MessageFlags.Ephemeral });
        return;
      }
      const reply = await joinQueue(interaction.user.id, interaction.options.getString('code', true), {
        kind: 'discord',
        guildId: interaction.guildId,
        channelId: interaction.channelId,
      });
      await interaction.reply(reply.ok ? reply.message : { content: reply.message, flags: MessageFlags.Ephemeral });
      return;
    }

    const reply = sub === 'leave' ? await leaveQueue(interaction.user.id) : await queueStatus(interaction.user.id);
    await interaction.reply({ content: reply.message, flags: MessageFlags.Ephemeral });
  },
};
