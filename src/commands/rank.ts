import { EmbedBuilder, SlashCommandBuilder } from 'discord.js';
import { ensureUser, prisma } from '../lib/db';
import { isProvisional, RANK_TIERS, rankFor } from '../lib/rank';
import { currentRankedSeason } from '../lib/rankedSeason';
import type { Command } from './types';

// Shows the VISIBLE rank tier (derived from hidden MMR — the number itself is
// never displayed) plus the ranked record.
export const rank: Command = {
  data: new SlashCommandBuilder()
    .setName('rank')
    .setDescription("View a player's ranked tier and record")
    .addUserOption((opt) => opt.setName('user').setDescription('Whose rank to view (default: you)')),
  async execute(interaction) {
    const target = interaction.options.getUser('user') ?? interaction.user;
    const user = await ensureUser(target.id);
    const tier = rankFor(user.mmr);
    const peak = rankFor(user.peakMmr);
    const provisional = isProvisional(user.rankedMatches);
    const winRate = user.rankedMatches > 0 ? Math.round((user.rankedWins / user.rankedMatches) * 100) : 0;
    const [queued, season] = await Promise.all([
      prisma.rankedQueue.findUnique({ where: { userId: target.id } }),
      currentRankedSeason(),
    ]);

    const embed = new EmbedBuilder()
      .setTitle(`${tier.emoji} ${target.username} — ${tier.name}${provisional ? ' (calibrating)' : ''}`)
      .setColor(tier.color)
      .addFields(
        {
          name: 'Record',
          value:
            user.rankedMatches > 0
              ? `**${user.rankedWins}W – ${user.rankedLosses}L** (${winRate}% over ${user.rankedMatches} matches)`
              : 'No ranked matches yet — queue up with /ranked join!',
        },
        { name: 'Peak', value: `${peak.emoji} ${peak.name}`, inline: true },
        { name: 'Status', value: queued ? '⏳ In queue' : 'Not queued', inline: true },
        ...(season
          ? [{ name: 'Season', value: `**${season.name}** — ends <t:${Math.floor(season.endsAt.getTime() / 1000)}:R>`, inline: true }]
          : []),
      )
      .setFooter({
        text: `Tiers: ${RANK_TIERS.map((t) => t.name).join(' → ')}` + (provisional ? ' · Calibrating ranks move faster' : ''),
      });

    await interaction.reply({ embeds: [embed] });
  },
};
