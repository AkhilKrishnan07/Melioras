import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { normalizeCode } from '../lib/codes';
import { GAME } from '../lib/constants';
import { ensureUser, prisma } from '../lib/db';
import { isRealCardProtected, SANDBOX_PROTECT_MSG } from '../lib/sandbox';
import { durabilityBar } from '../lib/stats';
import type { Command } from './types';

class InsufficientFundsError extends Error {}

export const repair: Command = {
  data: new SlashCommandBuilder()
    .setName('repair')
    .setDescription('Restore a card to full durability')
    .addStringOption((opt) =>
      opt.setName('code').setDescription('The card code, e.g. K7M2XA').setRequired(true),
    ),
  async execute(interaction) {
    const code = normalizeCode(interaction.options.getString('code', true));
    await ensureUser(interaction.user.id);

    const card = await prisma.card.findUnique({ where: { code }, include: { definition: true } });
    if (!card || card.ownerId !== interaction.user.id) {
      await interaction.reply({ content: `You don't own a card with code \`${code}\`.`, flags: MessageFlags.Ephemeral });
      return;
    }
    if (await isRealCardProtected(interaction.user.id, card.sandboxed)) {
      await interaction.reply({ content: SANDBOX_PROTECT_MSG, flags: MessageFlags.Ephemeral });
      return;
    }
    if (card.durability >= 100) {
      await interaction.reply({
        content: `**${card.definition.name}** is already at full durability.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const cost = (100 - card.durability) * GAME.repairCostPerPoint;

    try {
      await prisma.$transaction(async (tx) => {
        const paid = await tx.user.updateMany({
          where: { id: interaction.user.id, balance: { gte: cost } },
          data: { balance: { decrement: cost } },
        });
        if (paid.count === 0) throw new InsufficientFundsError();
        // Re-check ownership inside the transaction (it could have been traded)
        const repaired = await tx.card.updateMany({
          where: { id: card.id, ownerId: interaction.user.id },
          data: { durability: 100 },
        });
        if (repaired.count === 0) throw new Error('Card changed owners mid-repair');
      });
    } catch (err) {
      if (err instanceof InsufficientFundsError) {
        await interaction.reply({
          content:
            `Repairing **${card.definition.name}** costs ${GAME.dustSymbol} **${cost.toLocaleString()} ${GAME.dustName}** — ` +
            `you can't afford it yet. Burn spare cards with /burn to earn ${GAME.dustName}!`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      throw err;
    }

    await interaction.reply(
      `🔧 **${card.definition.name}** \`${card.code}\` repaired for ${GAME.dustSymbol} ${cost.toLocaleString()} ${GAME.dustName}!\n` +
        `Durability: ${durabilityBar(100)}`,
    );
  },
};
