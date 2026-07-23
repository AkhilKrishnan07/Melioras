// Burning cards for Stardust, Karuta dust-style: destroy a card, get material
// currency scaled by rarity and condition. Burns are confirmed with buttons
// (customId `brn:<c|x>:<userId>:<code>`) — stateless like everything else.
import { ButtonInteraction, EmbedBuilder, MessageFlags } from 'discord.js';
import { GAME } from './constants';
import { conditionInfo } from './condition';
import { prisma } from './db';
import { isCardListed } from './market';
import { isRealCardProtected, SANDBOX_PROTECT_MSG } from './sandbox';

export function burnValue(rarity: string, condition: string, morph?: string | null): number {
  const base = GAME.burnDustByRarity[rarity] ?? GAME.burnDustByRarity.c;
  const mult = GAME.burnConditionMult[condition] ?? 1;
  return Math.round(base * mult * (morph ? GAME.burnMorphMult : 1));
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

  // Confirm: re-fetch and re-verify ownership at burn time
  const card = await prisma.card.findUnique({ where: { code }, include: { definition: true } });
  if (card && (await isRealCardProtected(ownerId, card.sandboxed))) {
    await interaction.reply({ content: SANDBOX_PROTECT_MSG, flags: MessageFlags.Ephemeral });
    return;
  }
  if (!card || card.ownerId !== ownerId) {
    await interaction.update({
      embeds: [
        EmbedBuilder.from(interaction.message.embeds[0])
          .setColor(0xe74c3c)
          .setFooter({ text: 'Burn failed — you no longer own this card.' }),
      ],
      components: [],
    });
    return;
  }
  if (await isCardListed(card.id)) {
    await interaction.reply({ content: '🏷️ That card is listed on the market — /market cancel it before burning.', flags: MessageFlags.Ephemeral });
    return;
  }

  const dust = burnValue(card.definition.rarity, card.condition, card.morph);
  await prisma.$transaction(async (tx) => {
    // Any applied frame survives the fire — back to its owner's inventory
    await tx.userFrame.updateMany({ where: { cardId: card.id }, data: { cardId: null } });
    // Conditional delete guards against a concurrent trade/burn
    const deleted = await tx.card.deleteMany({ where: { id: card.id, ownerId } });
    if (deleted.count === 0) throw new Error('Card changed owners mid-burn');
    await tx.user.update({ where: { id: ownerId }, data: { balance: { increment: dust } } });
  });

  await interaction.update({
    embeds: [
      EmbedBuilder.from(interaction.message.embeds[0])
        .setColor(0xe67e22)
        .setFooter({ text: `🔥 Burned! +${dust.toLocaleString()} ${GAME.dustName}` }),
    ],
    components: [],
  });
}
