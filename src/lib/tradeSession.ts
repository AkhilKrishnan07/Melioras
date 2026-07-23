// Flexible "build your offer, then confirm" trading — cards, currency,
// frames, and banners on both sides, built up interactively via buttons and
// modals rather than fixed slash-command options (Discord commands can't
// take an arbitrary-length list of items).
//
// State lives in the DB (TradeSession/TradeItem), not in the customId — this
// is the one deliberate exception to the bot's usual "all state in the
// customId" rule, because an offer can grow to many items. The customId only
// ever carries a short session id + action code (`trd:<action>:<sessionId>`
// for buttons, `trdm:<action>:<sessionId>` for modals), so it still survives
// restarts and works on any shard — the session row is the source of truth.
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  EmbedBuilder,
  Message,
  MessageFlags,
  ModalBuilder,
  ModalSubmitInteraction,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { Prisma, TradeSession } from '@prisma/client';
import { normalizeCode } from './codes';
import { conditionInfo } from './condition';
import { GAME } from './constants';
import { allBanners, allFrames, bannerInfo, frameInfo } from './cosmetics';
import { ensureUser, prisma } from './db';
import { recordCardEvent } from './cardHistory';
import { isCardListed } from './market';
import { rarityInfo } from './rarity';
import { isSandbox } from './sandbox';
import { cardPoints, currencyPoints, framePoints, bannerPoints } from './tradeValue';

const CURRENCY_FIELDS = ['tickets', 'balance', 'gems'] as const;
type CurrencyField = (typeof CURRENCY_FIELDS)[number];
const CURRENCY_LABEL: Record<CurrencyField, string> = { tickets: GAME.ticketName, balance: GAME.dustName, gems: GAME.gemName };
const CURRENCY_SYMBOL: Record<CurrencyField, string> = { tickets: GAME.ticketSymbol, balance: GAME.dustSymbol, gems: GAME.gemSymbol };

type FullSession = Prisma.TradeSessionGetPayload<{
  include: { items: { include: { card: { include: { definition: true } }; frame: true } } };
}>;

function side(session: TradeSession, userId: string): 'initiator' | 'target' | null {
  if (userId === session.initiatorId) return 'initiator';
  if (userId === session.targetId) return 'target';
  return null;
}

async function fullSession(sessionId: string): Promise<FullSession | null> {
  return prisma.tradeSession.findUnique({
    where: { id: sessionId },
    include: { items: { include: { card: { include: { definition: true } }, frame: true } } },
  });
}

export async function createTradeSession(
  guildId: string,
  channelId: string,
  initiatorId: string,
  targetId: string,
): Promise<TradeSession> {
  return prisma.tradeSession.create({
    data: {
      guildId,
      channelId,
      initiatorId,
      targetId,
      expiresAt: new Date(Date.now() + GAME.tradeSessionMinutes * 60_000),
    },
  });
}

/** Best-effort visual expiry — the DB expiresAt check is what actually matters. */
export function scheduleTradeExpiry(sessionId: string, message: Message): void {
  setTimeout(
    () => {
      void (async () => {
        try {
          const expired = await prisma.tradeSession.updateMany({
            where: { id: sessionId, status: 'open' },
            data: { status: 'expired' },
          });
          if (expired.count === 0) return; // already resolved (completed/cancelled/etc.)
          await message.edit({ content: '⌛ This trade offer expired.', embeds: message.embeds, components: [] });
        } catch {
          // message may be gone/uneditable — the DB status change is what matters
        }
      })();
    },
    GAME.tradeSessionMinutes * 60_000,
  );
}

export type TradeSessionItemView = FullSession['items'][number];

/** Discord-markdown item description — also reused (asterisks stripped) by the admin panel. */
export function itemLine(item: TradeSessionItemView): string | null {
  if (item.kind === 'card' && item.card) {
    const info = rarityInfo(item.card.definition.rarity);
    const cond = conditionInfo(item.card.condition);
    const morph = item.card.morph ? ' 🌈' : '';
    return `${info.emoji} **${item.card.definition.name}** \`${item.card.code}\` v${item.card.printNumber} · ${cond.stars}${morph}`;
  }
  if (item.kind === 'currency' && item.currency && item.amount) {
    const field = item.currency as CurrencyField;
    return `${CURRENCY_SYMBOL[field]} **${item.amount.toLocaleString()}** ${CURRENCY_LABEL[field]}`;
  }
  if (item.kind === 'frame' && item.frame) {
    const def = frameInfo(item.frame.frameSlug);
    return `🖼️ **${def?.name ?? item.frame.frameSlug}**${def?.premium ? ' ⭐' : ''} (frame)`;
  }
  if (item.kind === 'banner' && item.bannerSlug) {
    const def = bannerInfo(item.bannerSlug);
    return `🏞️ **${def?.name ?? item.bannerSlug}** (banner)`;
  }
  return null;
}

export async function renderTradeMessage(sessionId: string) {
  const session = await fullSession(sessionId);
  if (!session) throw new Error('Trade session not found');

  const initiatorItems = session.items.filter((i) => i.side === 'initiator');
  const targetItems = session.items.filter((i) => i.side === 'target');
  const describe = (items: typeof initiatorItems) => {
    const lines = items.map(itemLine).filter((l): l is string => l !== null);
    return lines.length > 0 ? lines.join('\n') : '*(nothing yet)*';
  };

  const statusIcon = (locked: boolean, approved: boolean) => (approved ? '✅' : locked ? '🔒' : '⏳');
  const statusWord = (locked: boolean, approved: boolean) => (approved ? 'approved' : locked ? 'locked' : 'building');

  const bothLocked = session.initiatorLocked && session.targetLocked;
  const expired = session.status !== 'open';
  const embed = new EmbedBuilder()
    .setTitle('🔄 Trade Offer')
    .setColor(session.status === 'completed' ? 0x2ecc71 : session.status === 'open' ? 0xf39c12 : 0xe74c3c)
    .addFields(
      {
        name: `${statusIcon(session.initiatorLocked, session.initiatorApproved)} <@${session.initiatorId}> offers (${statusWord(session.initiatorLocked, session.initiatorApproved)})`,
        value: describe(initiatorItems),
        inline: true,
      },
      {
        name: `${statusIcon(session.targetLocked, session.targetApproved)} <@${session.targetId}> offers (${statusWord(session.targetLocked, session.targetApproved)})`,
        value: describe(targetItems),
        inline: true,
      },
    );

  if (session.status === 'open') {
    embed.setFooter({
      text: bothLocked
        ? '🔒 Both offers locked — review carefully, then ✅ Approve to finish. Unlock to make changes.'
        : `Step 1: 🔒 Lock your offer. Step 2 (once both locked): ✅ Approve. Expires ${session.expiresAt.toLocaleTimeString()}`,
    });
  } else {
    embed.setFooter({
      text: { completed: '✅ Trade completed!', cancelled: 'Trade cancelled.', expired: '⌛ Trade expired.', failed: '❌ Trade failed — an item was no longer available.' }[
        session.status
      ] ?? session.status,
    });
  }

  const suffix = sessionId;
  // Item-editing buttons are frozen once both sides lock (nobody should edit a
  // locked deal); Approve stays disabled until both lock (can't approve while
  // still building — this is the accidental-accept guard).
  const components = expired
    ? []
    : [
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder().setCustomId(`trd:a:${suffix}`).setLabel('Card').setEmoji('🎴').setStyle(ButtonStyle.Secondary).setDisabled(bothLocked),
          new ButtonBuilder().setCustomId(`trd:c:${suffix}`).setLabel('Currency').setEmoji('💰').setStyle(ButtonStyle.Secondary).setDisabled(bothLocked),
          new ButtonBuilder().setCustomId(`trd:f:${suffix}`).setLabel('Frame').setEmoji('🖼️').setStyle(ButtonStyle.Secondary).setDisabled(bothLocked),
          new ButtonBuilder().setCustomId(`trd:b:${suffix}`).setLabel('Banner').setEmoji('🏞️').setStyle(ButtonStyle.Secondary).setDisabled(bothLocked),
          new ButtonBuilder().setCustomId(`trd:r:${suffix}`).setLabel('Remove').setEmoji('🗑️').setStyle(ButtonStyle.Secondary).setDisabled(bothLocked),
        ),
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder().setCustomId(`trd:l:${suffix}`).setLabel('Lock / Unlock offer').setEmoji('🔒').setStyle(ButtonStyle.Primary),
          new ButtonBuilder()
            .setCustomId(`trd:v:${suffix}`)
            .setLabel('Approve')
            .setEmoji('✅')
            .setStyle(ButtonStyle.Success)
            .setDisabled(!bothLocked),
          new ButtonBuilder().setCustomId(`trd:x:${suffix}`).setLabel('Cancel Trade').setStyle(ButtonStyle.Danger),
        ),
      ];

  return { content: `<@${session.initiatorId}> ↔ <@${session.targetId}>`, embeds: [embed], components };
}

async function checkOpenAndActive(interaction: ButtonInteraction | ModalSubmitInteraction, sessionId: string): Promise<TradeSession | null> {
  const session = await prisma.tradeSession.findUnique({ where: { id: sessionId } });
  if (!session) {
    await interaction.reply({ content: 'This trade no longer exists.', flags: MessageFlags.Ephemeral });
    return null;
  }
  if (session.status !== 'open' || session.expiresAt < new Date()) {
    if (session.status === 'open') await prisma.tradeSession.update({ where: { id: sessionId }, data: { status: 'expired' } });
    await interaction.reply({ content: '⌛ This trade offer has expired or ended.', flags: MessageFlags.Ephemeral });
    return null;
  }
  const who = side(session, interaction.user.id);
  if (!who) {
    await interaction.reply({ content: 'This trade is not yours.', flags: MessageFlags.Ephemeral });
    return null;
  }
  return session;
}

// ---------------------------------------------------------------------------
// Buttons
// ---------------------------------------------------------------------------

export async function handleTradeButton(interaction: ButtonInteraction, parts: string[]): Promise<void> {
  const [action, sessionId] = parts;
  const session = await checkOpenAndActive(interaction, sessionId);
  if (!session) return;
  const who = side(session, interaction.user.id)!;
  const myLocked = who === 'initiator' ? session.initiatorLocked : session.targetLocked;

  // Editing actions require your side to be unlocked first.
  if (['a', 'c', 'f', 'b', 'r'].includes(action) && myLocked) {
    await interaction.reply({
      content: '🔒 Your offer is locked. Click **Lock / Unlock offer** to unlock it before making changes.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (action === 'a') {
    const modal = new ModalBuilder()
      .setCustomId(`trdm:a:${sessionId}`)
      .setTitle('Add a card')
      .addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId('code')
            .setLabel('Card code (see /collection)')
            .setPlaceholder('e.g. K7M2XA')
            .setStyle(TextInputStyle.Short)
            .setRequired(true),
        ),
      );
    await interaction.showModal(modal);
    return;
  }

  if (action === 'c') {
    const existing = await prisma.tradeItem.findMany({ where: { sessionId, side: who, kind: 'currency' } });
    const currentFor = (f: CurrencyField) => existing.find((e) => e.currency === f)?.amount ?? 0;
    const modal = new ModalBuilder()
      .setCustomId(`trdm:c:${sessionId}`)
      .setTitle('Offer currency')
      .addComponents(
        ...CURRENCY_FIELDS.map((field) =>
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId(field)
              .setLabel(`${CURRENCY_LABEL[field]} (0 to remove)`)
              .setValue(String(currentFor(field)))
              .setStyle(TextInputStyle.Short)
              .setRequired(false)
              .setMaxLength(10),
          ),
        ),
      );
    await interaction.showModal(modal);
    return;
  }

  if (action === 'f') {
    const modal = new ModalBuilder()
      .setCustomId(`trdm:f:${sessionId}`)
      .setTitle('Add a frame')
      .addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId('name')
            .setLabel('Frame name (must be unapplied — /frame remove first)')
            .setStyle(TextInputStyle.Short)
            .setRequired(true),
        ),
      );
    await interaction.showModal(modal);
    return;
  }

  if (action === 'b') {
    const modal = new ModalBuilder()
      .setCustomId(`trdm:b:${sessionId}`)
      .setTitle('Add a banner')
      .addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder().setCustomId('name').setLabel('Banner name').setStyle(TextInputStyle.Short).setRequired(true),
        ),
      );
    await interaction.showModal(modal);
    return;
  }

  if (action === 'r') {
    const modal = new ModalBuilder()
      .setCustomId(`trdm:r:${sessionId}`)
      .setTitle('Remove an item from your offer')
      .addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId('what')
            .setLabel('Card code, frame/banner name, or tickets/dust/gems')
            .setStyle(TextInputStyle.Short)
            .setRequired(true),
        ),
      );
    await interaction.showModal(modal);
    return;
  }

  if (action === 'x') {
    await prisma.tradeSession.update({ where: { id: sessionId }, data: { status: 'cancelled' } });
    await interaction.update({ ...(await renderTradeMessage(sessionId)) });
    return;
  }

  // Step 1: Lock / Unlock. Locking freezes your offer; unlocking clears BOTH
  // approvals (the deal may be about to change) and re-opens editing.
  if (action === 'l') {
    if (myLocked) {
      await prisma.tradeSession.update({
        where: { id: sessionId },
        data:
          who === 'initiator'
            ? { initiatorLocked: false, initiatorApproved: false, targetApproved: false }
            : { targetLocked: false, initiatorApproved: false, targetApproved: false },
      });
    } else {
      await prisma.tradeSession.update({
        where: { id: sessionId },
        data: who === 'initiator' ? { initiatorLocked: true } : { targetLocked: true },
      });
    }
    await interaction.update({ ...(await renderTradeMessage(sessionId)) });
    return;
  }

  // Step 2: Approve — only valid once BOTH sides are locked.
  if (action === 'v') {
    if (!(session.initiatorLocked && session.targetLocked)) {
      await interaction.reply({
        content: '⚠️ Both sides must 🔒 **Lock** their offer before either can approve.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    await prisma.tradeSession.update({
      where: { id: sessionId },
      data: who === 'initiator' ? { initiatorApproved: true } : { targetApproved: true },
    });
    const refreshed = await prisma.tradeSession.findUniqueOrThrow({ where: { id: sessionId } });
    if (refreshed.initiatorApproved && refreshed.targetApproved) {
      await executeTradeSession(sessionId);
    }
    await interaction.update({ ...(await renderTradeMessage(sessionId)) });
  }
}

// ---------------------------------------------------------------------------
// Modals
// ---------------------------------------------------------------------------

class ItemError extends Error {}

type TradeSide = 'initiator' | 'target';

// ---------------------------------------------------------------------------
// Item mutations — extracted so the Discord modal handler AND the website share
// one implementation. Each throws ItemError on a validation failure; callers
// translate that into their own reply style. None of these touch lock/approval
// state — the caller clears approvals after a successful edit.
// ---------------------------------------------------------------------------

async function addCardItem(sessionId: string, who: TradeSide, userId: string, rawCode: string): Promise<void> {
  const code = normalizeCode(rawCode);
  const card = await prisma.card.findUnique({ where: { code }, include: { definition: true } });
  if (!card || card.ownerId !== userId) throw new ItemError(`You don't own a card with code \`${code}\`.`);
  if (await isCardListed(card.id)) throw new ItemError(`**${card.definition.name}** is listed on the market — cancel the listing before trading.`);
  const dup = await prisma.tradeItem.findFirst({ where: { sessionId, kind: 'card', cardId: card.id } });
  if (dup) throw new ItemError('That card is already in this trade.');
  const count = await prisma.tradeItem.count({ where: { sessionId, side: who, kind: 'card' } });
  if (count >= GAME.tradeMaxItemsPerSide) throw new ItemError(`You can offer at most ${GAME.tradeMaxItemsPerSide} cards.`);
  await prisma.tradeItem.create({ data: { sessionId, side: who, kind: 'card', cardId: card.id } });
}

async function setCurrencyItems(sessionId: string, who: TradeSide, values: Record<CurrencyField, string>): Promise<void> {
  for (const field of CURRENCY_FIELDS) {
    const raw = (values[field] ?? '').trim();
    if (raw === '') continue;
    const amount = Number.parseInt(raw, 10);
    if (!Number.isFinite(amount) || amount < 0) throw new ItemError(`${CURRENCY_LABEL[field]} must be a non-negative number.`);
    const existing = await prisma.tradeItem.findFirst({ where: { sessionId, side: who, kind: 'currency', currency: field } });
    if (amount === 0) {
      if (existing) await prisma.tradeItem.delete({ where: { id: existing.id } });
    } else if (existing) {
      await prisma.tradeItem.update({ where: { id: existing.id }, data: { amount } });
    } else {
      await prisma.tradeItem.create({ data: { sessionId, side: who, kind: 'currency', currency: field, amount } });
    }
  }
}

async function addFrameItem(sessionId: string, who: TradeSide, userId: string, rawName: string): Promise<void> {
  const query = rawName.trim().toLowerCase();
  const def = allFrames().find((f) => f.slug === query || f.name.toLowerCase() === query || f.name.toLowerCase().includes(query));
  if (!def) throw new ItemError(`No frame matches "${query}".`);
  const owned = await prisma.userFrame.findFirst({ where: { userId, frameSlug: def.slug, cardId: null } });
  if (!owned) throw new ItemError(`You don't have an unapplied **${def.name}** — remove it from any card first.`);
  const dup = await prisma.tradeItem.findFirst({ where: { sessionId, kind: 'frame', frameId: owned.id } });
  if (dup) throw new ItemError('That frame is already in this trade.');
  const count = await prisma.tradeItem.count({ where: { sessionId, side: who, kind: 'frame' } });
  if (count >= GAME.tradeMaxItemsPerSide) throw new ItemError(`You can offer at most ${GAME.tradeMaxItemsPerSide} frames.`);
  await prisma.tradeItem.create({ data: { sessionId, side: who, kind: 'frame', frameId: owned.id } });
}

async function addBannerItem(sessionId: string, who: TradeSide, userId: string, rawName: string): Promise<void> {
  const query = rawName.trim().toLowerCase();
  const def = allBanners().find((b) => b.slug === query || b.name.toLowerCase() === query || b.name.toLowerCase().includes(query));
  if (!def) throw new ItemError(`No banner matches "${query}".`);
  const owned = await prisma.userBanner.findUnique({ where: { userId_bannerSlug: { userId, bannerSlug: def.slug } } });
  if (!owned) throw new ItemError(`You don't own **${def.name}**.`);
  const dup = await prisma.tradeItem.findFirst({ where: { sessionId, side: who, kind: 'banner', bannerSlug: def.slug } });
  if (dup) throw new ItemError('That banner is already in this trade.');
  await prisma.tradeItem.create({ data: { sessionId, side: who, kind: 'banner', bannerSlug: def.slug } });
}

async function removeItem(sessionId: string, who: TradeSide, rawWhat: string): Promise<void> {
  const query = rawWhat.trim();
  const lower = query.toLowerCase();
  const currencyMap: Record<string, CurrencyField> = {
    ticket: 'tickets',
    tickets: 'tickets',
    dust: 'balance',
    stardust: 'balance',
    gem: 'gems',
    gems: 'gems',
  };
  if (currencyMap[lower]) {
    const item = await prisma.tradeItem.findFirst({ where: { sessionId, side: who, kind: 'currency', currency: currencyMap[lower] } });
    if (!item) throw new ItemError(`You haven't offered any ${lower}.`);
    await prisma.tradeItem.delete({ where: { id: item.id } });
    return;
  }
  const code = normalizeCode(query);
  const cardItem = await prisma.tradeItem.findFirst({ where: { sessionId, side: who, kind: 'card', card: { code } } });
  const frameDef = !cardItem
    ? allFrames().find((f) => f.slug === lower || f.name.toLowerCase() === lower || f.name.toLowerCase().includes(lower))
    : undefined;
  const frameItem = frameDef
    ? await prisma.tradeItem.findFirst({ where: { sessionId, side: who, kind: 'frame', frame: { frameSlug: frameDef.slug } } })
    : null;
  const bannerDef =
    !cardItem && !frameItem
      ? allBanners().find((b) => b.slug === lower || b.name.toLowerCase() === lower || b.name.toLowerCase().includes(lower))
      : undefined;
  const bannerItem = bannerDef
    ? await prisma.tradeItem.findFirst({ where: { sessionId, side: who, kind: 'banner', bannerSlug: bannerDef.slug } })
    : null;
  const target = cardItem ?? frameItem ?? bannerItem;
  if (!target) throw new ItemError(`Nothing matching "${query}" in your offer.`);
  await prisma.tradeItem.delete({ where: { id: target.id } });
}

export async function handleTradeModal(interaction: ModalSubmitInteraction): Promise<void> {
  if (!interaction.isFromMessage()) return; // required for the .update() calls below
  const [, action, sessionId] = interaction.customId.split(':');
  const session = await checkOpenAndActive(interaction, sessionId);
  if (!session) return;
  const who = side(session, interaction.user.id)!;
  const userId = interaction.user.id;

  // Defense in depth: the button that opened this modal already blocked locked
  // sides, but re-check in case the lock changed while the modal was open.
  if ((who === 'initiator' ? session.initiatorLocked : session.targetLocked)) {
    await interaction.reply({
      content: '🔒 Your offer is locked — unlock it before making changes.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  try {
    if (action === 'a') {
      await addCardItem(sessionId, who, userId, interaction.fields.getTextInputValue('code'));
    } else if (action === 'c') {
      await setCurrencyItems(sessionId, who, {
        tickets: interaction.fields.getTextInputValue('tickets'),
        balance: interaction.fields.getTextInputValue('balance'),
        gems: interaction.fields.getTextInputValue('gems'),
      });
    } else if (action === 'f') {
      await addFrameItem(sessionId, who, userId, interaction.fields.getTextInputValue('name'));
    } else if (action === 'b') {
      await addBannerItem(sessionId, who, userId, interaction.fields.getTextInputValue('name'));
    } else if (action === 'r') {
      await removeItem(sessionId, who, interaction.fields.getTextInputValue('what'));
    }
  } catch (err) {
    if (err instanceof ItemError) {
      await interaction.reply({ content: err.message, flags: MessageFlags.Ephemeral });
      return;
    }
    throw err;
  }

  // Any change to the offer clears BOTH approvals — prevents bait-and-switch
  // after someone approved. (The editor is unlocked by definition here; the
  // other side keeps its lock but must re-approve against the new offer.)
  await prisma.tradeSession.update({ where: { id: sessionId }, data: { initiatorApproved: false, targetApproved: false } });
  await interaction.update({ ...(await renderTradeMessage(sessionId)) });
}

// ---------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------

class TradeExecutionError extends Error {}

async function adjustCurrency(tx: Prisma.TransactionClient, userId: string, field: CurrencyField, delta: number): Promise<void> {
  if (delta >= 0) {
    await tx.user.update({ where: { id: userId }, data: { [field]: { increment: delta } } });
    return;
  }
  const res = await tx.user.updateMany({ where: { id: userId, [field]: { gte: -delta } }, data: { [field]: { increment: delta } } });
  if (res.count === 0) throw new TradeExecutionError(`Not enough ${CURRENCY_LABEL[field]}`);
}

/** Exported for the e2e test suite (drives the exact same path the Ready button uses). */
export async function executeTradeSession(sessionId: string): Promise<void> {
  try {
    await prisma.$transaction(async (tx) => {
      const session = await tx.tradeSession.findUniqueOrThrow({
        where: { id: sessionId },
        include: { items: { include: { card: { include: { definition: true } }, frame: true } } },
      });
      if (session.status !== 'open') return; // already resolved by a concurrent click

      if ((await isSandbox(session.initiatorId)) || (await isSandbox(session.targetId))) {
        throw new TradeExecutionError('sandbox');
      }

      let initiatorValue = 0;
      let targetValue = 0;
      const tradedCardIds: number[] = [];

      for (const item of session.items) {
        const giver = item.side === 'initiator' ? session.initiatorId : session.targetId;
        const receiver = item.side === 'initiator' ? session.targetId : session.initiatorId;

        if (item.kind === 'card' && item.card) {
          const moved = await tx.card.updateMany({ where: { id: item.card.id, ownerId: giver }, data: { ownerId: receiver } });
          if (moved.count === 0) throw new TradeExecutionError('card no longer owned');
          tradedCardIds.push(item.card.id);
          const points = cardPoints(item.card);
          if (item.side === 'initiator') initiatorValue += points;
          else targetValue += points;
        } else if (item.kind === 'currency' && item.currency && item.amount) {
          const field = item.currency as CurrencyField;
          await adjustCurrency(tx, giver, field, -item.amount);
          await adjustCurrency(tx, receiver, field, item.amount);
          const points = currencyPoints(field, item.amount);
          if (item.side === 'initiator') initiatorValue += points;
          else targetValue += points;
        } else if (item.kind === 'frame' && item.frame) {
          const moved = await tx.userFrame.updateMany({
            where: { id: item.frame.id, userId: giver, cardId: null },
            data: { userId: receiver },
          });
          if (moved.count === 0) throw new TradeExecutionError('frame no longer available');
          const points = framePoints(item.frame.frameSlug);
          if (item.side === 'initiator') initiatorValue += points;
          else targetValue += points;
        } else if (item.kind === 'banner' && item.bannerSlug) {
          const deleted = await tx.userBanner.deleteMany({ where: { userId: giver, bannerSlug: item.bannerSlug } });
          if (deleted.count === 0) throw new TradeExecutionError('banner no longer owned');
          await tx.userBanner.upsert({
            where: { userId_bannerSlug: { userId: receiver, bannerSlug: item.bannerSlug } },
            update: {},
            create: { userId: receiver, bannerSlug: item.bannerSlug },
          });
          await tx.user.updateMany({ where: { id: giver, bannerSlug: item.bannerSlug }, data: { bannerSlug: null } });
          const points = bannerPoints(item.bannerSlug);
          if (item.side === 'initiator') initiatorValue += points;
          else targetValue += points;
        }
      }

      // Frames belong to players, not cards — detach any frame riding on a traded card.
      // Dyes, by contrast, stay ON the card, so their ownership follows the card to
      // the receiver (each traded card belongs to exactly one new owner).
      if (tradedCardIds.length > 0) {
        await tx.userFrame.updateMany({ where: { cardId: { in: tradedCardIds } }, data: { cardId: null } });
        for (const item of session.items) {
          if (item.kind !== 'card' || !item.card) continue;
          const receiver = item.side === 'initiator' ? session.targetId : session.initiatorId;
          await tx.dye.updateMany({ where: { cardId: item.card.id }, data: { ownerId: receiver } });
        }
      }

      for (const item of session.items) {
        if (item.kind !== 'card' || !item.card) continue;
        const receiver = item.side === 'initiator' ? session.targetId : session.initiatorId;
        const giver = item.side === 'initiator' ? session.initiatorId : session.targetId;
        await recordCardEvent(tx, item.card.id, receiver, 'trade', giver);
      }

      await tx.tradeSession.update({
        where: { id: sessionId },
        data: { status: 'completed', completedAt: new Date(), initiatorValue, targetValue },
      });
    });
  } catch (err) {
    if (err instanceof TradeExecutionError) {
      await prisma.tradeSession.update({ where: { id: sessionId }, data: { status: 'failed' } });
      return;
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Web API — same DB-backed session, driven by page POSTs instead of Discord
// buttons/modals. Every guard mirrors the Discord path; execution reuses the
// exact same atomic executeTradeSession.
// ---------------------------------------------------------------------------

export interface TradeWebReply {
  ok: boolean;
  message: string;
}

/** Open a web trade toward another Discord user (by id). */
export async function createWebTradeSession(initiatorId: string, targetId: string): Promise<TradeWebReply & { sessionId?: string }> {
  const target = targetId.trim();
  if (!/^\d{15,21}$/.test(target)) return { ok: false, message: 'Enter a valid Discord user ID (the target must have used the bot at least once).' };
  if (target === initiatorId) return { ok: false, message: "You can't trade with yourself." };
  if ((await isSandbox(initiatorId)) || (await isSandbox(target))) return { ok: false, message: '🧪 Trading is disabled in sandbox mode.' };

  await ensureUser(initiatorId);
  await ensureUser(target);
  // guildId/channelId are Discord-only context; web sessions tag them 'web'.
  const session = await createTradeSession('web', 'web', initiatorId, target);
  return { ok: true, sessionId: session.id, message: 'Trade session opened.' };
}

/** The full session for a web viewer, or null. */
export async function getTradeSession(sessionId: string): Promise<FullSession | null> {
  return fullSession(sessionId);
}

/** Open sessions this user is part of (either side) — for a "your trades" list. */
export async function userOpenTrades(userId: string): Promise<TradeSession[]> {
  return prisma.tradeSession.findMany({
    where: { status: 'open', OR: [{ initiatorId: userId }, { targetId: userId }] },
    orderBy: { createdAt: 'desc' },
    take: 25,
  });
}

async function webGuard(sessionId: string, userId: string): Promise<{ session: TradeSession; who: TradeSide } | { error: string }> {
  const session = await prisma.tradeSession.findUnique({ where: { id: sessionId } });
  if (!session) return { error: 'This trade no longer exists.' };
  if (session.status !== 'open' || session.expiresAt < new Date()) {
    if (session.status === 'open') await prisma.tradeSession.update({ where: { id: sessionId }, data: { status: 'expired' } });
    return { error: 'This trade has expired or ended.' };
  }
  const who = side(session, userId);
  if (!who) return { error: 'This trade is not yours.' };
  return { session, who };
}

export type WebTradeAction = 'addcard' | 'currency' | 'addframe' | 'addbanner' | 'remove' | 'lock' | 'approve' | 'cancel';

/** Apply a web trade action. `input` is the parsed form body. */
export async function webTradeAction(
  sessionId: string,
  userId: string,
  action: WebTradeAction,
  input: Record<string, string>,
): Promise<TradeWebReply> {
  const g = await webGuard(sessionId, userId);
  if ('error' in g) return { ok: false, message: g.error };
  const { session, who } = g;
  const myLocked = who === 'initiator' ? session.initiatorLocked : session.targetLocked;

  if (action === 'cancel') {
    await prisma.tradeSession.update({ where: { id: sessionId }, data: { status: 'cancelled' } });
    return { ok: true, message: 'Trade cancelled.' };
  }

  if (action === 'lock') {
    if (myLocked) {
      await prisma.tradeSession.update({
        where: { id: sessionId },
        data:
          who === 'initiator'
            ? { initiatorLocked: false, initiatorApproved: false, targetApproved: false }
            : { targetLocked: false, initiatorApproved: false, targetApproved: false },
      });
      return { ok: true, message: 'Offer unlocked.' };
    }
    await prisma.tradeSession.update({
      where: { id: sessionId },
      data: who === 'initiator' ? { initiatorLocked: true } : { targetLocked: true },
    });
    return { ok: true, message: 'Offer locked. Approve once both sides have locked.' };
  }

  if (action === 'approve') {
    if (!(session.initiatorLocked && session.targetLocked)) {
      return { ok: false, message: '⚠️ Both sides must lock their offer before either can approve.' };
    }
    await prisma.tradeSession.update({
      where: { id: sessionId },
      data: who === 'initiator' ? { initiatorApproved: true } : { targetApproved: true },
    });
    const refreshed = await prisma.tradeSession.findUniqueOrThrow({ where: { id: sessionId } });
    if (refreshed.initiatorApproved && refreshed.targetApproved) await executeTradeSession(sessionId);
    const after = await prisma.tradeSession.findUniqueOrThrow({ where: { id: sessionId } });
    return {
      ok: after.status !== 'failed',
      message:
        after.status === 'completed'
          ? '✅ Trade completed!'
          : after.status === 'failed'
            ? '❌ Trade failed — an item was no longer available. Nothing changed hands.'
            : 'Approved — waiting on the other side to approve.',
    };
  }

  // Editing actions — require your side unlocked; clear both approvals after.
  if (myLocked) return { ok: false, message: '🔒 Your offer is locked — unlock it before making changes.' };
  try {
    if (action === 'addcard') await addCardItem(sessionId, who, userId, input.code ?? '');
    else if (action === 'currency') await setCurrencyItems(sessionId, who, { tickets: input.tickets ?? '', balance: input.balance ?? '', gems: input.gems ?? '' });
    else if (action === 'addframe') await addFrameItem(sessionId, who, userId, input.name ?? '');
    else if (action === 'addbanner') await addBannerItem(sessionId, who, userId, input.name ?? '');
    else if (action === 'remove') await removeItem(sessionId, who, input.what ?? '');
  } catch (err) {
    if (err instanceof ItemError) return { ok: false, message: err.message };
    throw err;
  }
  await prisma.tradeSession.update({ where: { id: sessionId }, data: { initiatorApproved: false, targetApproved: false } });
  return { ok: true, message: 'Offer updated.' };
}
