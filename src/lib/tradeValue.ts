// Heuristic point valuation for trade items — used ONLY for admin
// alt-account detection (lib/altDetection.ts), never for gameplay. All
// values are on a "points ≈ Stardust" scale so they can be summed and
// compared across item kinds.
import { GAME } from './constants';
import { burnValue } from './burn';
import { frameInfo, bannerInfo } from './cosmetics';
import type { TradeItem } from '@prisma/client';

export interface ValuableCard {
  definition: { rarity: string };
  condition: string;
  morph: string | null;
}

export function cardPoints(card: ValuableCard): number {
  // Reuses the game's own burn-value formula — a card is worth what it
  // would fetch if burned, which is already balanced by rarity/condition/morph.
  return burnValue(card.definition.rarity, card.condition, card.morph);
}

export function currencyPoints(currency: string, amount: number): number {
  switch (currency) {
    case 'tickets':
      return amount * GAME.tradeValueTicket;
    case 'gems':
      return amount * GAME.tradeValueGem;
    case 'balance':
    default:
      return amount; // 1 Stardust = 1 point (the baseline unit)
  }
}

export function framePoints(frameSlug: string): number {
  const def = frameInfo(frameSlug);
  return def ? def.priceGems * GAME.tradeValueGem : 0;
}

export function bannerPoints(bannerSlug: string): number {
  const def = bannerInfo(bannerSlug);
  return def ? def.priceGems * GAME.tradeValueGem : 0;
}

/**
 * Point value of a single TradeItem row. Callers must resolve related rows
 * first (Card for 'card' items, UserFrame.frameSlug for 'frame' items) since
 * a bare TradeItem only stores foreign keys, not the data needed to price it.
 */
export function itemPoints(item: TradeItem, related: { card?: ValuableCard | null; frameSlug?: string | null }): number {
  switch (item.kind) {
    case 'card':
      return related.card ? cardPoints(related.card) : 0;
    case 'currency':
      return item.currency && item.amount ? currencyPoints(item.currency, item.amount) : 0;
    case 'frame':
      return related.frameSlug ? framePoints(related.frameSlug) : 0;
    case 'banner':
      return item.bannerSlug ? bannerPoints(item.bannerSlug) : 0;
    default:
      return 0;
  }
}
