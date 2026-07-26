import { EmbedBuilder, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { marginWord, playRankedMatch, playerMatchHistory, rankedStatus } from '../lib/matchmaking';
import { rankFor } from '../lib/rank';
import type { Command } from './types';

// Ranked is INSTANT and async (lib/matchmaking.ts): joining plays one match
// right away against a snapshot of a similar-rank player who has queued this
// season — no waiting for a live opponent.
export const ranked: Command = {
  data: new SlashCommandBuilder()
    .setName('ranked')
    .setDescription('Ranked matchmaking — queue a card and instantly fight a similar-rank rival')
    .addSubcommand((sc) =>
      sc
        .setName('join')
        .setDescription('Play a ranked match instantly with a card')
        .addStringOption((opt) =>
          opt.setName('code').setDescription('The card code to fight with, e.g. K7M2XA').setRequired(true),
        ),
    )
    .addSubcommand((sc) => sc.setName('leave').setDescription('(Ranked is instant now — nothing to leave)'))
    .addSubcommand((sc) => sc.setName('status').setDescription('Check your ranked tier and this season\'s record'))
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
      await interaction.deferReply();
      const reply = await playRankedMatch(interaction.user.id, interaction.options.getString('code', true), {
        kind: 'discord',
        guildId: interaction.guildId,
        channelId: interaction.channelId,
      });
      await interaction.editReply({ content: reply.message });
      return;
    }

    if (sub === 'leave') {
      await interaction.reply({ content: 'Ranked matches are instant now — there\'s no queue to leave. Just /ranked join whenever you want to play!', flags: MessageFlags.Ephemeral });
      return;
    }

    const reply = await rankedStatus(interaction.user.id);
    await interaction.reply({ content: reply.message, flags: MessageFlags.Ephemeral });
  },
};
