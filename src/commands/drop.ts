import { InteractionContextType, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { GAME } from '../lib/constants';
import { ensureUser, prisma } from '../lib/db';
import { spawnDrop } from '../lib/drops';
import type { Command } from './types';

class InsufficientTicketsError extends Error {}

export const drop: Command = {
  data: new SlashCommandBuilder()
    .setName('drop')
    .setDescription(
      `Spend ${GAME.dropCostTickets} ${GAME.ticketName} to summon an extra drop (you get first grab)`,
    )
    .setContexts(InteractionContextType.Guild),
  async execute(interaction) {
    const channel = interaction.channel;
    if (!channel || !channel.isSendable()) {
      await interaction.reply({ content: "I can't send drops in this channel.", flags: MessageFlags.Ephemeral });
      return;
    }

    await ensureUser(interaction.user.id);
    try {
      await prisma.$transaction(async (tx) => {
        const paid = await tx.user.updateMany({
          where: { id: interaction.user.id, tickets: { gte: GAME.dropCostTickets } },
          data: { tickets: { decrement: GAME.dropCostTickets } },
        });
        if (paid.count === 0) throw new InsufficientTicketsError();
      });
    } catch (err) {
      if (err instanceof InsufficientTicketsError) {
        await interaction.reply({
          content: `You need ${GAME.ticketSymbol} **${GAME.dropCostTickets} ${GAME.ticketName}** for an extra drop. /daily gives ${GAME.dailyTickets}!`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      throw err;
    }

    await interaction.reply(
      `${GAME.ticketSymbol} <@${interaction.user.id}> spent **${GAME.dropCostTickets} ${GAME.ticketName}** on an extra drop — ` +
        `they get first pick for **${GAME.dropBuyerGraceSec}s**!`,
    );
    await spawnDrop(channel, interaction.guildId!, interaction.user.id);
  },
};
