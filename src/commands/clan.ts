import { EmbedBuilder, MessageFlags, SlashCommandBuilder, time } from 'discord.js';
import { GAME } from '../lib/constants';
import { ensureUser, prisma } from '../lib/db';
import { isSandbox } from '../lib/sandbox';
import { getSeasonStandings } from '../lib/seasons';
import type { Command } from './types';

class InsufficientFundsError extends Error {}

const NAME_PATTERN = /^[\w '\-]{3,24}$/;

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

    // Clan membership is real-economy state — no changes from inside sandbox
    if (['create', 'join', 'leave'].includes(sub) && (await isSandbox(userId))) {
      await interaction.reply({
        content: '🧪 Clan management is disabled in sandbox mode — `/sandbox off` first.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (sub === 'create') {
      const name = interaction.options.getString('name', true).trim();
      if (!NAME_PATTERN.test(name)) {
        await interaction.reply({
          content: 'Clan names must be 3–24 characters: letters, numbers, spaces, hyphens, apostrophes.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      const existingMembership = await prisma.clanMember.findUnique({ where: { userId } });
      if (existingMembership) {
        await interaction.reply({ content: 'You are already in a clan — /clan leave first.', flags: MessageFlags.Ephemeral });
        return;
      }
      if (await prisma.clan.findUnique({ where: { name } })) {
        await interaction.reply({ content: `A clan named **${name}** already exists.`, flags: MessageFlags.Ephemeral });
        return;
      }

      try {
        await prisma.$transaction(async (tx) => {
          const paid = await tx.user.updateMany({
            where: { id: userId, tickets: { gte: GAME.clanCreateCostTickets } },
            data: { tickets: { decrement: GAME.clanCreateCostTickets } },
          });
          if (paid.count === 0) throw new InsufficientFundsError();
          const created = await tx.clan.create({ data: { name, leaderId: userId } });
          await tx.clanMember.create({ data: { userId, clanId: created.id } });
        });
      } catch (err) {
        if (err instanceof InsufficientFundsError) {
          await interaction.reply({
            content: `Founding a clan costs ${GAME.ticketSymbol} **${GAME.clanCreateCostTickets} ${GAME.ticketName}**.`,
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        throw err;
      }
      await interaction.reply(`🏯 Clan **${name}** founded! Recruit members with \`/clan join name:${name}\`.`);
      return;
    }

    if (sub === 'join') {
      const name = interaction.options.getString('name', true).trim();
      const membership = await prisma.clanMember.findUnique({ where: { userId } });
      if (membership) {
        await interaction.reply({ content: 'You are already in a clan — /clan leave first.', flags: MessageFlags.Ephemeral });
        return;
      }
      const target = await prisma.clan.findUnique({ where: { name } });
      if (!target) {
        await interaction.reply({
          content: `No clan named **${name}** (names are case-sensitive).`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      await prisma.clanMember.create({ data: { userId, clanId: target.id } });
      await interaction.reply(`🏯 <@${userId}> joined **${target.name}**! Win /battle duels to earn war points.`);
      return;
    }

    if (sub === 'leave') {
      const membership = await prisma.clanMember.findUnique({ where: { userId }, include: { clan: true } });
      if (!membership) {
        await interaction.reply({ content: 'You are not in a clan.', flags: MessageFlags.Ephemeral });
        return;
      }
      await prisma.$transaction(async (tx) => {
        await tx.clanMember.delete({ where: { userId } });
        if (membership.clan.leaderId === userId) {
          const successor = await tx.clanMember.findFirst({
            where: { clanId: membership.clanId },
            orderBy: { joinedAt: 'asc' },
          });
          if (successor) {
            await tx.clan.update({ where: { id: membership.clanId }, data: { leaderId: successor.userId } });
          } else {
            await tx.clan.delete({ where: { id: membership.clanId } });
          }
        }
      });
      await interaction.reply({ content: `You left **${membership.clan.name}**.`, flags: MessageFlags.Ephemeral });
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
