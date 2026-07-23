// Ownership history: an insert-only log of every time a card changes hands.
// Powers /cardinfo (Discord) and the website's card detail page. Written
// inside the same transaction as the ownership change it records, so the
// log can never drift from reality.
import { Prisma } from '@prisma/client';

export type CardEventReason = 'pull' | 'grab' | 'trade' | 'admin_gift' | 'market';

export const REASON_LABEL: Record<CardEventReason, string> = {
  pull: 'Gacha pull',
  grab: 'Grabbed from a drop',
  trade: 'Traded',
  admin_gift: 'Admin gift',
  market: 'Bought on the market',
};

export async function recordCardEvent(
  tx: Prisma.TransactionClient,
  cardId: number,
  toUserId: string,
  reason: CardEventReason,
  fromUserId: string | null = null,
): Promise<void> {
  await tx.cardEvent.create({ data: { cardId, fromUserId, toUserId, reason } });
}
