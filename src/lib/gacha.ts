// Shared gacha pull execution — used by /pull and the "Pull again" button.
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
} from 'discord.js';
import { conditionInfo } from './condition';
import { GAME } from './constants';
import { ensureUser, prisma } from './db';
import { appEmoji, rarityEmoji } from './emojis';
import { mintCard, randomDefinition } from './mint';
import { morphLabel } from './morph';
import { isSandbox } from './sandbox';
import { rarityInfo, rollRarity } from './rarity';
import { renderCard } from './render';

class InsufficientTicketsError extends Error {}

export type PullOutcome =
  | { ok: true; embeds: EmbedBuilder[]; files: AttachmentBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] }
  | { ok: false; message: string };

export function pullAgainRow(): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId('pl:again')
      .setLabel(`Pull again — ${GAME.pullCostTickets} Ticket`)
      .setEmoji(appEmoji('ticket'))
      .setStyle(ButtonStyle.Primary),
  );
}

export type PulledCard = Awaited<ReturnType<typeof mintCard>>;
export type PullCardResult = { ok: true; card: PulledCard } | { ok: false; reason: 'no-tickets' };

/** Core gacha transaction — shared by Discord (/pull, buttons) and the website. */
export async function pullCard(userId: string): Promise<PullCardResult> {
  await ensureUser(userId);
  const inSandbox = await isSandbox(userId);

  try {
    const card = await prisma.$transaction(async (tx) => {
      const paid = await tx.user.updateMany({
        where: { id: userId, tickets: { gte: GAME.pullCostTickets } },
        data: { tickets: { decrement: GAME.pullCostTickets } },
      });
      if (paid.count === 0) throw new InsufficientTicketsError();

      const def = await randomDefinition(tx, rollRarity());
      if (!def) throw new Error('No card definitions exist — run `npm run db:seed` first.');
      return mintCard(tx, def.id, userId, undefined, inSandbox, 'pull');
    });
    return { ok: true, card };
  } catch (err) {
    if (err instanceof InsufficientTicketsError) return { ok: false, reason: 'no-tickets' };
    throw err;
  }
}

export async function runPull(userId: string): Promise<PullOutcome> {
  const result = await pullCard(userId);
  if (!result.ok) {
    return {
      ok: false,
      message: `You need ${appEmoji('ticket')} **${GAME.pullCostTickets} ${GAME.ticketName}** for a pull. /daily gives ${GAME.dailyTickets}!`,
    };
  }
  const card = result.card;

  const info = rarityInfo(card.definition.rarity);
  const cond = conditionInfo(card.condition);
  const image = await renderCard({
    ...card.definition,
    printNumber: card.printNumber,
    condition: card.condition,
    morph: card.morph,
  });

  const embed = new EmbedBuilder()
    .setTitle(`${info.emoji} ${card.definition.name}${card.morph ? ' 🌈' : ''}`)
    .setDescription(
      `${rarityEmoji(card.definition.rarity)} **${info.label}** · *${card.definition.series}*\n` +
        `\`${card.code}\` · Version **v${card.printNumber}** · ${cond.stars} ${cond.label}\n` +
        (card.morph ? `🌈 **MORPH!** ${morphLabel(card.morph)} — a rare color variant!\n` : '') +
        `Pulled by <@${userId}>`,
    )
    .setColor(info.color)
    .setImage('attachment://pull.png');

  return {
    ok: true,
    embeds: [embed],
    files: [new AttachmentBuilder(image, { name: 'pull.png' })],
    components: [pullAgainRow()],
  };
}
