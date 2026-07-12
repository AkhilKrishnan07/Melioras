import { ButtonInteraction, EmbedBuilder, MessageFlags } from 'discord.js';
import { prisma } from './db';
import { isSandbox } from './sandbox';

// Trades are stateless: everything needed to execute lives in the button's
// customId (`tr:a:<initiator>:<target>:<giveCode>:<receiveCode>`). This
// survives bot restarts and works identically on any shard.

class TradeFailedError extends Error {}

export async function handleTradeButton(interaction: ButtonInteraction, parts: string[]): Promise<void> {
  const [action, initiatorId, targetId, giveCode, receiveCode] = parts;

  if (action === 'd') {
    if (interaction.user.id !== initiatorId && interaction.user.id !== targetId) {
      await interaction.reply({ content: 'This trade is not yours to decline.', flags: MessageFlags.Ephemeral });
      return;
    }
    await interaction.update({
      embeds: [
        EmbedBuilder.from(interaction.message.embeds[0])
          .setColor(0xe74c3c)
          .setFooter({ text: `Declined by ${interaction.user.username}` }),
      ],
      components: [],
    });
    return;
  }

  // Accept
  if (interaction.user.id !== targetId) {
    await interaction.reply({
      content: 'Only the user this trade was offered to can accept it.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  // Re-verify at accept time: a party may have entered sandbox since the offer
  if ((await isSandbox(initiatorId)) || (await isSandbox(targetId))) {
    await interaction.reply({
      content: '🧪 Trade blocked — one of you is in sandbox mode.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  try {
    await prisma.$transaction(async (tx) => {
      // Conditional updates double as ownership re-verification: if either
      // card changed hands since the offer was posted, count is 0 and the
      // whole transaction rolls back.
      const gave = await tx.card.updateMany({
        where: { code: giveCode, ownerId: initiatorId },
        data: { ownerId: targetId },
      });
      if (gave.count === 0) throw new TradeFailedError();

      const received = await tx.card.updateMany({
        where: { code: receiveCode, ownerId: targetId },
        data: { ownerId: initiatorId },
      });
      if (received.count === 0) throw new TradeFailedError();

      // Frames belong to players, not cards — return any applied frames to
      // their owners' inventories rather than letting them ride along.
      await tx.userFrame.updateMany({
        where: { card: { code: { in: [giveCode, receiveCode] } } },
        data: { cardId: null },
      });
    });
  } catch (err) {
    if (err instanceof TradeFailedError) {
      await interaction.update({
        embeds: [
          EmbedBuilder.from(interaction.message.embeds[0])
            .setColor(0xe74c3c)
            .setFooter({ text: 'Trade failed — one of the cards is no longer owned by the right person.' }),
        ],
        components: [],
      });
      return;
    }
    throw err;
  }

  await interaction.update({
    embeds: [
      EmbedBuilder.from(interaction.message.embeds[0])
        .setColor(0x2ecc71)
        .setFooter({ text: '✅ Trade completed!' }),
    ],
    components: [],
  });
}
