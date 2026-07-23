import { EmbedBuilder, MessageFlags, SlashCommandBuilder, time } from 'discord.js';
import { GAME } from '../lib/constants';
import { createClan, joinClan, leaveClan } from '../lib/clanActions';
import { ensureUser, prisma } from '../lib/db';
import { getSeasonStandings } from '../lib/seasons';
import type { Command } from './types';

export const clan: Command = {
  data: new SlashCommandBuilder()
    .setName('clan')
    .setDescription('Clans: team up and earn war points from battles')
    .addSubcommand((sub) =>
      sub
        .setName('create')
        .setDescription(`Found a clan (costs ${GAME.clanCreateCostTickets} ${GAME.ticketName})`)
        .addStringOption((opt) =>
          opt.setName('name').setDescription('Clan name (3–24 characters)').setRequired(true).setMaxLength(24),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('join')
        .setDescription('Join an existing clan')
        .addStringOption((opt) =>
          opt.setName('name').setDescription('Exact clan name').setRequired(true).setMaxLength(24),
        ),
    )
    .addSubcommand((sub) => sub.setName('leave').setDescription('Leave your clan'))
    .addSubcommand((sub) =>
      sub
        .setName('info')
        .setDescription('View a clan')
        .addStringOption((opt) =>
          opt.setName('name').setDescription('Clan name (defaults to yours)').setMaxLength(24),
        ),
    )
    .addSubcommand((sub) => sub.setName('leaderboard').setDescription('Top clans by war points'))
    .addSubcommand((sub) => sub.setName('war').setDescription('Current war season standings')),
  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    const userId = interaction.user.id;
    await ensureUser(userId);

    if (sub === 'create' || sub === 'join' || sub === 'leave') {
      const reply =
        sub === 'create'
          ? await createClan(userId, interaction.options.getString('name', true))
          : sub === 'join'
            ? await joinClan(userId, interaction.options.getString('name', true))
            : await leaveClan(userId);
      await interaction.reply({ content: reply.message, flags: reply.ok ? undefined : MessageFlags.Ephemeral });
      return;
    }

    if (sub === 'info') {
      const name = interaction.options.getString('name')?.trim();
      let clanRow;
      if (name) {
        clanRow = await prisma.clan.findUnique({ where: { name }, include: { members: true } });
      } else {
        const membership = await prisma.clanMember.findUnique({
          where: { userId },
          include: { clan: { include: { members: true } } },
        });
        clanRow = membership?.clan;
      }
      if (!clanRow) {
        await interaction.reply({
          content: name ? `No clan named **${name}**.` : 'You are not in a clan. Try `/clan info name:<clan>`.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const topMembers = [...clanRow.members].sort((a, b) => b.points - a.points).slice(0, 10);
      const embed = new EmbedBuilder()
        .setTitle(`🏯 ${clanRow.name}`)
        .setColor(0xe67e22)
        .addFields(
          { name: 'Leader', value: `<@${clanRow.leaderId}>`, inline: true },
          { name: 'Members', value: `${clanRow.members.length}`, inline: true },
          { name: 'War Points', value: `⚔️ ${clanRow.warPoints.toLocaleString()}`, inline: true },
          {
            name: 'Top contributors',
            value:
              topMembers.map((m, i) => `**${i + 1}.** <@${m.userId}> — ${m.points.toLocaleString()} pts`).join('\n') ||
              '*No battles yet*',
          },
        );
      await interaction.reply({ embeds: [embed] });
      return;
    }

    if (sub === 'war') {
      const standings = await getSeasonStandings();
      const medals = ['🥇', '🥈', '🥉'];
      const embed = new EmbedBuilder()
        .setTitle(`⚔️ Clan War — Season ${standings.season?.number ?? '?'}`)
        .setColor(0xc0392b)
        .setDescription(
          standings.topClans.length > 0
            ? standings.topClans
                .map((c, i) => `${medals[i] ?? `**${i + 1}.**`} **${c.name}** — ${c.warPoints.toLocaleString()} pts`)
                .join('\n')
            : '*No war points scored yet this season — win /battle duels for your clan!*',
        )
        .addFields({
          name: 'Season rewards',
          value: GAME.seasonRewardTickets
            .map(
              (r, i) =>
                `${medals[i]} every member gets ${GAME.ticketSymbol} **${r}** + ${GAME.gemSymbol} **${GAME.seasonRewardGems[i]}**`,
            )
            .join('\n'),
        });
      if (standings.season) {
        embed.addFields({ name: 'Season ends', value: time(standings.season.endsAt, 'R'), inline: true });
      }
      if (standings.lastWinner) {
        embed.setFooter({
          text: `Season ${standings.lastWinner.seasonNumber} champions: ${standings.lastWinner.clanName} (${standings.lastWinner.points.toLocaleString()} pts)`,
        });
      }
      await interaction.reply({ embeds: [embed] });
      return;
    }

    // leaderboard
    const clans = await prisma.clan.findMany({ orderBy: { warPoints: 'desc' }, take: 10 });
    const medals = ['🥇', '🥈', '🥉'];
    const embed = new EmbedBuilder()
      .setTitle('🏆 Clan War Leaderboard')
      .setColor(0xe67e22)
      .setDescription(
        clans.length > 0
          ? clans
              .map((c, i) => `${medals[i] ?? `**${i + 1}.**`} **${c.name}** — ⚔️ ${c.warPoints.toLocaleString()} pts`)
              .join('\n')
          : '*No clans yet — found one with /clan create!*',
      );
    await interaction.reply({ embeds: [embed] });
  },
};
