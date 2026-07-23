// Marketplace: list a card for a fixed price, anyone buys it.
//
// Trade (lib/tradeSession.ts) is direct, negotiated, player-to-player. The
// market is the async, price-discovery half: put a card up, walk away, someone
// buys it whenever. A card stays owned by its seller while listed, but
// ownership-changing / destructive actions are blocked (isCardListed guards
// burn, trade, battle, ranked) so a listed card can't be double-spent.
//
// Buying is ONE atomic transaction with conditional updateMany guards (same
// discipline as trades and grabs): buyer currency down, seller currency up
// (minus a burned fee — an economy sink), card ownership moved, applied frame
// detached back to the seller, applied dye following the card, the sale logged
// as a CardEvent('market'), and the listing deleted. Any guard failing rolls
// the whole thing back — no partial sale.
import { Prisma } from '@prisma/client';
import { normalizeCode } from './codes';
import { recordCardEvent } from './cardHistory';
import { GAME } from './constants';
import { ensureUser, prisma } from './db';
import { isSandbox } from './sandbox';

export type MarketCurrency = 'tickets' | 'balance';

const CURRENCY_LABEL: Record<MarketCurrency, string> = {
  tickets: `${GAME.ticketName} ${GAME.ticketSymbol}`,
  balance: `${GAME.dustName} ${GAME.dustSymbol}`,
};

export function marketCurrencyLabel(currency: string): string {
  return CURRENCY_LABEL[currency as MarketCurrency] ?? currency;
}

/** Is this card currently listed on the market? Guards destructive actions. */
export async function isCardListed(cardId: number): Promise<boolean> {
  return (await prisma.marketListing.count({ where: { cardId } })) > 0;
}

export interface MarketReply {
  ok: boolean;
  message: string;
}

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------

export async function createListing(
  sellerId: string,
  rawCode: string,
  price: number,
  currency: MarketCurrency,
): Promise<MarketReply> {
  const code = normalizeCode(rawCode);
  await ensureUser(sellerId);

  if (await isSandbox(sellerId)) {
    return { ok: false, message: '🧪 The market is disabled in sandbox — /sandbox exit first.' };
  }
  if (!Number.isInteger(price) || price < GAME.marketMinPrice || price > GAME.marketMaxPrice) {
    return {
      ok: false,
      message: `Price must be a whole number between ${GAME.marketMinPrice} and ${GAME.marketMaxPrice.toLocaleString()}.`,
    };
  }

  const card = await prisma.card.findUnique({ where: { code }, include: { definition: true, listing: true } });
  if (!card || card.ownerId !== sellerId) {
    return { ok: false, message: `You don't own a card with code \`${code}\`.` };
  }
  if (card.sandboxed) {
    return { ok: false, message: '🧪 Sandbox cards can\'t be sold on the real market.' };
  }
  if (card.listing) {
    return { ok: false, message: `**${card.definition.name}** is already listed (\`${card.listing.id}\`). Cancel it first.` };
  }
  if (card.durability <= 0) {
    return { ok: false, message: `**${card.definition.name}** is injured — /repair it before selling.` };
  }

  const listingCount = await prisma.marketListing.count({ where: { sellerId } });
  if (listingCount >= GAME.marketMaxListingsPerUser) {
    return { ok: false, message: `You already have ${GAME.marketMaxListingsPerUser} active listings (the max). Sell or cancel some first.` };
  }

  try {
    const listing = await prisma.marketListing.create({
      data: { sellerId, cardId: card.id, price, currency },
    });
    return {
      ok: true,
      message:
        `🏷️ Listed **${card.definition.name}** \`${card.code}\` for **${price.toLocaleString()} ${marketCurrencyLabel(currency)}**.\n` +
        `Listing ID \`${listing.id}\` — anyone can \`/market buy id:${listing.id}\`. Cancel with \`/market cancel id:${listing.id}\`.`,
    };
  } catch (err) {
    // Unique(cardId) race: two list clicks at once
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      return { ok: false, message: 'That card was just listed elsewhere — check /market mine.' };
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Cancel
// ---------------------------------------------------------------------------

export async function cancelListing(sellerId: string, listingId: string): Promise<MarketReply> {
  const listing = await prisma.marketListing.findUnique({ where: { id: listingId }, include: { card: { include: { definition: true } } } });
  if (!listing || listing.sellerId !== sellerId) {
    return { ok: false, message: 'No listing of yours with that ID — see /market mine.' };
  }
  const removed = await prisma.marketListing.deleteMany({ where: { id: listingId, sellerId } });
  if (removed.count === 0) return { ok: false, message: 'That listing was already sold or cancelled.' };
  return { ok: true, message: `❌ Delisted **${listing.card.definition.name}** \`${listing.card.code}\`.` };
}

// ---------------------------------------------------------------------------
// Buy (atomic)
// ---------------------------------------------------------------------------

class BuyError extends Error {}

export interface BuyResult extends MarketReply {
  card?: { code: string; name: string };
  paid?: number;
  currency?: string;
}

export async function buyListing(buyerId: string, listingId: string): Promise<BuyResult> {
  await ensureUser(buyerId);
  if (await isSandbox(buyerId)) {
    return { ok: false, message: '🧪 The market is disabled in sandbox — /sandbox exit first.' };
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      const listing = await tx.marketListing.findUnique({
        where: { id: listingId },
        include: { card: { include: { definition: true } } },
      });
      if (!listing) throw new BuyError('That listing is gone — it was sold or cancelled.');
      if (listing.sellerId === buyerId) throw new BuyError('You can\'t buy your own listing. Cancel it with /market cancel.');

      const field = listing.currency as MarketCurrency;
      const price = listing.price;
      // Fee is burned from the economy; seller gets the remainder.
      const fee = Math.floor(price * GAME.marketFeePct);
      const sellerGets = price - fee;

      // Buyer pays — conditional guard rejects if they can't afford it.
      const paid = await tx.user.updateMany({
        where: { id: buyerId, [field]: { gte: price } },
        data: { [field]: { decrement: price } },
      });
      if (paid.count === 0) throw new BuyError(`You can't afford this — it costs ${price.toLocaleString()} ${marketCurrencyLabel(field)}.`);

      // Move the card — guard against the seller having traded/burned it since.
      const moved = await tx.card.updateMany({
        where: { id: listing.cardId, ownerId: listing.sellerId },
        data: { ownerId: buyerId },
      });
      if (moved.count === 0) throw new BuyError('The seller no longer owns that card — the listing is void.');

      // Pay the seller their cut.
      await tx.user.update({ where: { id: listing.sellerId }, data: { [field]: { increment: sellerGets } } });

      // Applied frame detaches back to the seller (frames belong to players,
      // like in trades); an applied dye follows the card to the buyer.
      await tx.userFrame.updateMany({ where: { cardId: listing.cardId }, data: { cardId: null } });
      await tx.dye.updateMany({ where: { cardId: listing.cardId }, data: { ownerId: buyerId } });

      await recordCardEvent(tx, listing.cardId, buyerId, 'market', listing.sellerId);
      await tx.marketListing.delete({ where: { id: listing.id } });

      return {
        code: listing.card.code,
        name: listing.card.definition.name,
        price,
        currency: field,
        sellerId: listing.sellerId,
      };
    });

    return {
      ok: true,
      card: { code: result.code, name: result.name },
      paid: result.price,
      currency: result.currency,
      message:
        `✅ Bought **${result.name}** \`${result.code}\` for **${result.price.toLocaleString()} ${marketCurrencyLabel(result.currency)}**!\n` +
        `It's yours now — see it with \`/view ${result.code}\`.`,
    };
  } catch (err) {
    if (err instanceof BuyError) return { ok: false, message: err.message };
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Browse / query
// ---------------------------------------------------------------------------

export type MarketListingRow = Prisma.MarketListingGetPayload<{ include: { card: { include: { definition: true; dye: true } } } }>;

export interface BrowseFilters {
  rarity?: string;
  currency?: MarketCurrency;
  maxPrice?: number;
  sellerId?: string;
}

export async function browseListings(filters: BrowseFilters, page: number, pageSize: number = GAME.marketBrowsePageSize): Promise<{ rows: MarketListingRow[]; total: number }> {
  const where: Prisma.MarketListingWhereInput = {};
  if (filters.currency) where.currency = filters.currency;
  if (filters.maxPrice !== undefined) where.price = { lte: filters.maxPrice };
  if (filters.sellerId) where.sellerId = filters.sellerId;
  if (filters.rarity) where.card = { is: { definition: { is: { rarity: filters.rarity } } } };

  const [rows, total] = await Promise.all([
    prisma.marketListing.findMany({
      where,
      include: { card: { include: { definition: true, dye: true } } },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.marketListing.count({ where }),
  ]);
  return { rows, total };
}

export async function userListings(sellerId: string): Promise<MarketListingRow[]> {
  return prisma.marketListing.findMany({
    where: { sellerId },
    include: { card: { include: { definition: true, dye: true } } },
    orderBy: { createdAt: 'desc' },
  });
}
