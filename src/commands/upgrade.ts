import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { normalizeCode } from '../lib/codes';
import { GAME } from '../lib/constants';
import { conditionInfo, nextCondition } from '../lib/condition';
import { ensureUser, prisma } from '../lib/db';
import { isRealCardProtected, SANDBOX_PROTECT_MSG } from '../lib/sandbox';
import { purityGrade } from '../lib/stats';
import type { Command } from './types';

class InsufficientFundsError extends Error {}

export const upgrade: Command = {
  data: new SlashCommandBuilder()
    .setName('upgrade')
    .setDescription("Improve a card's condition by one tier (boosts its Purity stat)")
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

    const target = nextCondition(card.condition);
    if (!target) {
      await interaction.reply({
        content: `✨ **${card.definition.name}** is already Mint — it can't get any better.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const cost = GAME.upgradeCost[target] ?? 0;

    try {
      await prisma.$transaction(async (tx) => {
        const paid = await tx.user.updateMany({
          where: { id: interaction.user.id, balance: { gte: cost } },
          data: { balance: { decrement: cost } },
        });
        if (paid.count === 0) throw new InsufficientFundsError();
        // Guard against a concurrent trade/upgrade changing the card under us
        const updated = await tx.card.updateMany({
          where: { id: card.id, ownerId: interaction.user.id, condition: card.condition },
          data: { condition: target },
        });
        if (updated.count === 0) throw new Error('Card changed mid-upgrade — try again');
      });
    } catch (err) {
      if (err instanceof InsufficientFundsError) {
        await interaction.reply({
          content:
            `Upgrading to **${conditionInfo(target).label}** costs ${GAME.dustSymbol} **${cost.toLocaleString()} ${GAME.dustName}** — ` +
            `you can't afford it yet. Burn spare cards with /burn to earn ${GAME.dustName}!`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      throw err;
    }

    const from = conditionInfo(card.condition);
    const to = conditionInfo(target);
    await interaction.reply(
      `✨ **${card.definition.name}** \`${card.code}\` upgraded: ${from.stars} ${from.label} → **${to.stars} ${to.label}** ` +
        `(Purity ${purityGrade(card.condition)} → **${purityGrade(target)}**) for ${GAME.dustSymbol} ${cost.toLocaleString()} ${GAME.dustName}.`,
    );
  },
};
