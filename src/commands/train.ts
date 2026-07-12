import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { normalizeCode } from '../lib/codes';
import { GAME } from '../lib/constants';
import { ensureUser, prisma } from '../lib/db';
import { resolveMinigame, trainingCost } from '../lib/minigames';
import { isRealCardProtected, SANDBOX_PROTECT_MSG } from '../lib/sandbox';
import type { Command } from './types';

class InsufficientDustError extends Error {}

export const train: Command = {
  data: new SlashCommandBuilder()
    .setName('train')
    .setDescription('Level up a card through a training minigame (harder & pricier each level)')
    .addStringOption((opt) =>
      opt.setName('card').setDescription('Card code, e.g. K7M2XA').setRequired(true),
    ),
  async execute(interaction) {
    const code = normalizeCode(interaction.options.getString('card', true));
    const card = await prisma.card.findUnique({ where: { code }, include: { definition: true } });
    if (!card || card.ownerId !== interaction.user.id) {
      await interaction.reply({ content: `You don't own a card with code \`${code}\`.`, flags: MessageFlags.Ephemeral });
      return;
    }
    if (await isRealCardProtected(interaction.user.id, card.sandboxed)) {
      await interaction.reply({ content: SANDBOX_PROTECT_MSG, flags: MessageFlags.Ephemeral });
      return;
    }
    if (card.level >= GAME.maxCardLevel) {
      await interaction.reply({
        content: `🏅 **${card.definition.name}** is already max level (Lv${GAME.maxCardLevel}).`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    if (card.durability <= 0) {
      await interaction.reply({
        content: `🤕 **${card.definition.name}** is injured — /repair it before training.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const cost = trainingCost(card.level);
    await ensureUser(interaction.user.id);
    try {
      await prisma.$transaction(async (tx) => {
        const paid = await tx.user.updateMany({
          where: { id: interaction.user.id, balance: { gte: cost } },
          data: { balance: { decrement: cost } },
        });
        if (paid.count === 0) throw new InsufficientDustError();
      });
    } catch (err) {
      if (err instanceof InsufficientDustError) {
        await interaction.reply({
          content:
            `Training **${card.definition.name}** (Lv${card.level} → Lv${card.level + 1}) costs ` +
            `${GAME.dustSymbol} **${cost.toLocaleString()} ${GAME.dustName}** — burn spare cards with /burn to earn more.`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      throw err;
    }

    const game = resolveMinigame(card.definition);
    await game.start(interaction, card, card.level, cost);
  },
};
