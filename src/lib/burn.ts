// Burning cards for Stardust, Karuta dust-style: destroy a card, get material
// currency scaled by rarity and condition. Burns are confirmed with buttons
// (customId `brn:<c|x>:<userId>:<code>`) — stateless like everything else.
import { ButtonInteraction, EmbedBuilder, MessageFlags } from 'discord.js';
import { normalizeCode } from './codes';
import { GAME } from './constants';
import { conditionInfo } from './condition';
import { ensureUser, prisma } from './db';
import { isCardListed } from './market';
import { isRealCardProtected, SANDBOX_PROTECT_MSG } from './sandbox';

export function burnValue(rarity: string, condition: string, morph?: string | null): number {
  const base = GAME.burnDustByRarity[rarity] ?? GAME.burnDustByRarity.c;
  const mult = GAME.burnConditionMult[condition] ?? 1;
  return Math.round(base * mult * (morph ? GAME.burnMorphMult : 1));
}

export interface BurnResult {
  ok: boolean;
  message: string;
  dust?: number;
}

/**
 * Destroy a card the caller owns, crediting Stardust. All guards (ownership,
 * sandbox protection, market-listed) run here so the /burn button and the
 * website share one code path. Ownership is re-verified inside the transaction.
 */
export async function burnCard(userId: string, rawCode: string): Promise<BurnResult> {
  const code = normalizeCode(rawCode);
  await ensureUser(userId);

  const card = await prisma.card.findUnique({ where: { code }, include: { definition: true } });
  if (card && (await isRealCardProtected(userId, card.sandboxed))) {
    return { ok: false, message: SANDBOX_PROTECT_MSG };
  }
  if (!card || card.ownerId !== userId) {
    return { ok: false, message: `You don't own a card with code \`${code}\`.` };
  }
  if (await isCardListed(card.id)) {
    return { ok: false, message: '🏷️ That card is listed on the market — cancel the listing before burning.' };
  }

  const dust = burnValue(card.definition.rarity, card.condition, card.morph);
  await prisma.$transaction(async (tx) => {
    // Any applied frame survives the fire — back to its owner's inventory
    await tx.userFrame.updateMany({ where: { cardId: card.id }, data: { cardId: null } });
    // Conditional delete guards against a concurrent trade/burn
    const deleted = await tx.card.deleteMany({ where: { id: card.id, ownerId: userId } });
    if (deleted.count === 0) throw new Error('Card changed owners mid-burn');
    // Track destroyed copies of this variant for the /lookup "burnt" stat.
    await tx.cardDefinition.update({ where: { id: card.definitionId }, data: { burnedCount: { increment: 1 } } });
    await tx.user.update({ where: { id: userId }, data: { balance: { increment: dust } } });
  });

  return {
    ok: true,
    dust,
    message: `🔥 Burned **${card.definition.name}** \`${card.code}\` — +${dust.toLocaleString()} ${GAME.dustName}.`,
  };
}

export async function handleBurnButton(interaction: ButtonInteraction, parts: string[]): Promise<void> {
  const [action, ownerId, code] = parts;

  if (interaction.user.id !== ownerId) {
    await interaction.reply({ content: 'Only the card\'s owner can decide this.', flags: MessageFlags.Ephemeral });
    return;
  }

  if (action === 'x') {
    await interaction.update({
      embeds: [
        EmbedBuilder.from(interaction.message.embeds[0]).setColor(0x95a5a6).setFooter({ text: 'Burn cancelled.' }),
      ],
      components: [],
    });
    return;
  }

  // Confirm — burnCard re-verifies ownership at burn time and runs every guard.
  const result = await burnCard(ownerId, code);
  if (!result.ok) {
    await interaction.update({
      embeds: [
        EmbedBuilder.from(interaction.message.embeds[0])
          .setColor(0xe74c3c)
          .setFooter({ text: `Burn failed — ${result.message.replace(/[*`]/g, '')}`.slice(0, 2048) }),
      ],
      components: [],
    });
    return;
  }

  await interaction.update({
    embeds: [
      EmbedBuilder.from(interaction.message.embeds[0])
        .setColor(0xe67e22)
        .setFooter({ text: `🔥 Burned! +${(result.dust ?? 0).toLocaleString()} ${GAME.dustName}` }),
    ],
    components: [],
  });
}
