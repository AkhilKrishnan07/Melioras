import { EmbedBuilder, SlashCommandBuilder } from 'discord.js';
import { GAME } from '../lib/constants';
import { prisma } from '../lib/db';
import { appEmoji } from '../lib/emojis';
import type { Command } from './types';

const MEDALS = ['🥇', '🥈', '🥉'];

export const leaderboard: Command = {
  data: new SlashCommandBuilder()
    .setName('leaderboard')
    .setDescription('Global top collectors')
    .addStringOption((opt) =>
      opt
        .setName('type')
        .setDescription('What to rank by')
        .addChoices(
          { name: 'Cards owned', value: 'cards' },
          { name: GAME.ticketName, value: 'tickets' },
          { name: GAME.dustName, value: 'stardust' },
        ),
    ),
  async execute(interaction) {
    const type = interaction.options.getString('type') ?? 'cards';
    let lines: string[];

    if (type === 'tickets') {
      const users = await prisma.user.findMany({
        orderBy: { tickets: 'desc' },
        take: 10,
        where: { tickets: { gt: 0 } },
      });
      lines = users.map(
        (u, i) =>
          `${MEDALS[i] ?? `**${i + 1}.**`} <@${u.id}> — ${appEmoji('ticket')} ${u.tickets.toLocaleString()}`,
      );
    } else if (type === 'stardust') {
      const users = await prisma.user.findMany({
        orderBy: { balance: 'desc' },
        take: 10,
        where: { balance: { gt: 0 } },
      });
      lines = users.map(
        (u, i) =>
          `${MEDALS[i] ?? `**${i + 1}.**`} <@${u.id}> — ${appEmoji('stardust')} ${u.balance.toLocaleString()}`,
      );
    } else {
      const groups = await prisma.card.groupBy({
        by: ['ownerId'],
        where: { ownerId: { not: null } },
        _count: { _all: true },
        orderBy: { _count: { id: 'desc' } },
        take: 10,
      });
      lines = groups.map(
        (g, i) => `${MEDALS[i] ?? `**${i + 1}.**`} <@${g.ownerId}> — 🎴 ${g._count._all.toLocaleString()} cards`,
      );
    }

    const embed = new EmbedBuilder()
      .setTitle(
        type === 'tickets'
          ? `🏆 Top ${GAME.ticketName}`
          : type === 'stardust'
            ? `🏆 Top ${GAME.dustName}`
            : '🏆 Top Collectors',
      )
      .setDescription(lines.length > 0 ? lines.join('\n') : '*Nothing here yet — be the first!*')
      .setColor(0xf1c40f);

    await interaction.reply({ embeds: [embed] });
  },
};
