// Gacha "wish" — pick 1 of 3. A wish rolls THREE candidate definitions (each an
// independent weighted-rarity roll), charges the ticket up front, and shows all
// three with pick buttons. The player picks ONE, and how FAST they pick becomes
// the minted card's Swiftness (under 0.5s = S). A WishSession row holds the
// candidates + a claimed flag so a paid wish can only ever mint one card, made
// race-safe by a conditional updateMany (same pattern as drop claims).
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
} from 'discord.js';
import type { CardDefinition, WishSession } from '@prisma/client';
import { conditionInfo } from './condition';
import { GAME } from './constants';
import { ensureUser, prisma } from './db';
import { appEmoji, rarityEmoji } from './emojis';
import { mintCard, randomDefinition } from './mint';
import { morphLabel } from './morph';
import { isSandbox } from './sandbox';
import { rarityInfo, rollRarity } from './rarity';
import { renderCard, renderDropRow } from './render';
import { swiftnessGrade } from './stats';

class InsufficientTicketsError extends Error {}
class AlreadyClaimedError extends Error {}

export type PullOutcome =
  | { ok: true; embeds: EmbedBuilder[]; files: AttachmentBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] }
  | { ok: false; message: string };

export type MintedCard = Awaited<ReturnType<typeof mintCard>>;

/** The "Wish again" button — starts a fresh wish for whoever clicks. */
export function pullAgainRow(): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId('pl:again')
      .setLabel(`Wish again — ${GAME.pullCostTickets} ${GAME.pullCostTickets === 1 ? 'Ticket' : GAME.ticketName}`)
      .setEmoji(appEmoji('ticket'))
      .setStyle(ButtonStyle.Primary),
  );
}

export type WishStart =
  | { ok: true; sessionId: string; defs: CardDefinition[] }
  | { ok: false; reason: 'no-tickets' };

/**
 * Start a wish: charge one ticket and roll `wishChoices` candidates into a
 * WishSession — all inside one transaction, so a failed roll never eats the
 * ticket. Shared by Discord (/pull, "Wish again") and the website.
 */
export async function startWish(userId: string): Promise<WishStart> {
  await ensureUser(userId);
  const inSandbox = await isSandbox(userId);
  try {
    return await prisma.$transaction(async (tx) => {
      const paid = await tx.user.updateMany({
        where: { id: userId, tickets: { gte: GAME.pullCostTickets } },
        data: { tickets: { decrement: GAME.pullCostTickets } },
      });
      if (paid.count === 0) throw new InsufficientTicketsError();

      const defs: CardDefinition[] = [];
      for (let i = 0; i < GAME.wishChoices; i++) {
        const d = await randomDefinition(tx, rollRarity());
        if (d) defs.push(d);
      }
      if (defs.length === 0) throw new Error('No card definitions exist — run `npm run db:seed` first.');

      const session = await tx.wishSession.create({
        data: { userId, defIds: JSON.stringify(defs.map((d) => d.id)), sandboxed: inSandbox },
      });
      return { ok: true as const, sessionId: session.id, defs };
    });
  } catch (err) {
    if (err instanceof InsufficientTicketsError) return { ok: false, reason: 'no-tickets' };
    throw err;
  }
}

export type WishPick = { ok: true; card: MintedCard; claimMs: number } | { ok: false; reason: 'claimed' | 'bad-slot' };

/**
 * Claim one candidate from a wish. Atomically flips `claimed` (so only the first
 * pick wins) and mints the chosen definition with `claimMs = clickAt − shownAt`
 * — the pick speed that becomes the card's Swiftness. Caller supplies `clickAt`
 * (captured the instant the click/request arrived) for an accurate timing.
 */
export async function pickWishCard(session: WishSession, slot: number, clickAt: number): Promise<WishPick> {
  const defIds: number[] = JSON.parse(session.defIds);
  if (!Number.isInteger(slot) || slot < 0 || slot >= defIds.length) return { ok: false, reason: 'bad-slot' };
  const claimMs = Math.max(0, clickAt - session.shownAt.getTime());
  try {
    const card = await prisma.$transaction(async (tx) => {
      const won = await tx.wishSession.updateMany({ where: { id: session.id, claimed: false }, data: { claimed: true } });
      if (won.count === 0) throw new AlreadyClaimedError();
      return mintCard(tx, defIds[slot], session.userId, claimMs, session.sandboxed, 'pull');
    });
    await prisma.wishSession.delete({ where: { id: session.id } }).catch(() => {});
    return { ok: true, card, claimMs };
  } catch (err) {
    if (err instanceof AlreadyClaimedError) return { ok: false, reason: 'claimed' };
    throw err;
  }
}

const SWIFT_HINT = '⚡ Under **0.5s** = **S** Swiftness · <2s = A · <5s = B · <15s = C';

/** The 3-card "pick one" message shown right after a wish is started. */
export async function wishChoiceMessage(sessionId: string, defs: CardDefinition[]): Promise<{ embeds: EmbedBuilder[]; files: AttachmentBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] }> {
  const image = await renderDropRow(defs);
  const buttons = defs.map((d, i) =>
    new ButtonBuilder()
      .setCustomId(`wp:${sessionId}:${i}`)
      .setLabel(`${i + 1}. ${d.name}`.slice(0, 80))
      .setEmoji(rarityEmoji(d.rarity))
      .setStyle(ButtonStyle.Secondary),
  );
  const embed = new EmbedBuilder()
    .setTitle('✨ Make a Wish — pick 1 of 3!')
    .setColor(0x5865f2)
    .setDescription(
      `Three cards shimmer into view. **Pick one** — and pick **fast**: your click speed is minted into the card's ` +
        `**Swiftness** (which powers its stats and ranked strength).\n${SWIFT_HINT}. The timer is already running!`,
    )
    .setImage('attachment://wish.png');
  return { embeds: [embed], files: [new AttachmentBuilder(image, { name: 'wish.png' })], components: [new ActionRowBuilder<ButtonBuilder>().addComponents(buttons)] };
}

/** Start a wish and return the pick-one message (or a "need tickets" outcome). */
export async function runWish(userId: string): Promise<PullOutcome> {
  const start = await startWish(userId);
  if (!start.ok) {
    return { ok: false, message: `You need ${appEmoji('ticket')} **${GAME.pullCostTickets} ${GAME.ticketName}** to wish. /daily gives ${GAME.dailyTickets}!` };
  }
  return { ok: true, ...(await wishChoiceMessage(start.sessionId, start.defs)) };
}

/** The result message shown after a card is picked. */
export async function wishResultMessage(card: MintedCard, claimMs: number, userId: string): Promise<{ embeds: EmbedBuilder[]; files: AttachmentBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] }> {
  const info = rarityInfo(card.definition.rarity);
  const cond = conditionInfo(card.condition);
  const swift = swiftnessGrade(claimMs);
  const image = await renderCard({ ...card.definition, printNumber: card.printNumber, condition: card.condition, morph: card.morph });
  const embed = new EmbedBuilder()
    .setTitle(`${info.emoji} ${card.definition.name}${card.morph ? ' 🌈' : ''}`)
    .setColor(info.color)
    .setDescription(
      `${rarityEmoji(card.definition.rarity)} **${info.label}** · *${card.definition.series}*\n` +
        `\`${card.code}\` · Version **v${card.printNumber}** · ${cond.stars} ${cond.label}\n` +
        `⚡ Picked in **${(claimMs / 1000).toFixed(2)}s** → Swiftness **${swift}**` +
        (card.morph ? `\n🌈 **MORPH!** ${morphLabel(card.morph)} — a rare color variant!` : '') +
        `\nWished by <@${userId}>`,
    )
    .setImage('attachment://wish.png');
  return { embeds: [embed], files: [new AttachmentBuilder(image, { name: 'wish.png' })], components: [pullAgainRow()] };
}

/** wp:<sessionId>:<slot> — a player picks one candidate from their wish. */
export async function handleWishPick(interaction: ButtonInteraction, parts: string[]): Promise<void> {
  const clickAt = Date.now(); // capture the instant the click arrived, before any DB latency
  const [sessionId, slotStr] = parts;
  const session = await prisma.wishSession.findUnique({ where: { id: sessionId } });
  if (!session) {
    await interaction.reply({ content: '⌛ This wish expired — start a new one with `/pull`.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (session.userId !== interaction.user.id) {
    await interaction.reply({ content: "🔒 This isn't your wish.", flags: MessageFlags.Ephemeral });
    return;
  }
  if (session.claimed) {
    await interaction.reply({ content: 'You already picked a card from this wish.', flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.deferUpdate();
  const result = await pickWishCard(session, Number.parseInt(slotStr, 10), clickAt);
  if (!result.ok) {
    await interaction.followUp({ content: 'You already picked a card from this wish.', flags: MessageFlags.Ephemeral });
    return;
  }
  const out = await wishResultMessage(result.card, result.claimMs, interaction.user.id);
  await interaction.editReply({ embeds: out.embeds, files: out.files, components: out.components, attachments: [] });
}
