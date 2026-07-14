import { InteractionContextType, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { prisma } from '../lib/db';
import { isSandbox } from '../lib/sandbox';
import { createTradeSession, renderTradeMessage, scheduleTradeExpiry } from '../lib/tradeSession';
import type { Command } from './types';

export const trade: Command = {
  data: new SlashCommandBuilder()
    .setName('trade')
    .setDescription('Open a flexible trade offer — add cards, currency, frames, and banners, then confirm')
    .setContexts(InteractionContextType.Guild)
    .addUserOption((opt) => opt.setName('with').setDescription('Who you want to trade with').setRequired(true)),
  async execute(interaction) {
    const target = interaction.options.getUser('with', true);

    if (target.bot || target.id === interaction.user.id) {
      await interaction.reply({ content: 'Pick a real trade partner (not yourself or a bot).', flags: MessageFlags.Ephemeral });
      return;
    }
    if ((await isSandbox(interaction.user.id)) || (await isSandbox(target.id))) {
      await interaction.reply({
        content: '🧪 Trading is disabled while either player is in sandbox mode — sandbox items can never leak out.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const existing = await prisma.tradeSession.findFirst({
      where: {
        guildId: interaction.guildId!,
        status: 'open',
        OR: [
          { initiatorId: interaction.user.id, targetId: target.id },
          { initiatorId: target.id, targetId: interaction.user.id },
        ],
      },
    });
    if (existing) {
      await interaction.reply({
        content: `You already have an open trade with ${target.username} — finish or cancel it first.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const session = await createTradeSession(interaction.guildId!, interaction.channelId, interaction.user.id, target.id);
    await interaction.reply(await renderTradeMessage(session.id));
    const sent = await interaction.fetchReply();
    await prisma.tradeSession.update({ where: { id: session.id }, data: { messageId: sent.id } });
    scheduleTradeExpiry(session.id, sent);
  },
};
