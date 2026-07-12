import { Prisma } from '@prisma/client';
import { generateCardCode } from './codes';
import { rollCondition } from './condition';
import { rollMorph } from './morph';

/**
 * Mint a new print of a card definition inside an existing transaction.
 *
 * Increments the definition's version counter (Mazoku-style: the Nth copy of
 * a character ever minted is vN), rolls its condition, and creates the Card
 * row. Running inside a transaction means a failed claim/pull never burns a
 * version number or leaves an orphaned card.
 *
 * `claimMs` is how fast the card was grabbed from a drop (feeds the
 * Swiftness stat); omit for gacha pulls.
 *
 * Sandbox mints (`sandboxed: true`) PEEK at the version counter instead of
 * consuming it, so test sessions can never inflate real version numbers.
 */
export async function mintCard(
  tx: Prisma.TransactionClient,
  definitionId: number,
  ownerId: string,
  claimMs?: number,
  sandboxed = false,
) {
  const def = sandboxed
    ? await tx.cardDefinition.findUniqueOrThrow({ where: { id: definitionId } }).then((d) => ({
        ...d,
        totalPrints: d.totalPrints + 1,
      }))
    : await tx.cardDefinition.update({
        where: { id: definitionId },
        data: { totalPrints: { increment: 1 } },
      });

  // Retry on the (astronomically rare) code collision — the unique
  // constraint on Card.code is the source of truth.
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return await tx.card.create({
        data: {
          code: generateCardCode(),
          printNumber: def.totalPrints,
          condition: rollCondition(),
          claimMs: claimMs ?? null,
          morph: rollMorph(),
          sandboxed,
          definitionId,
          ownerId,
        },
        include: { definition: true },
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002' && attempt < 4) {
        continue;
      }
      throw err;
    }
  }
  throw new Error('Failed to generate a unique card code');
}

/** Pick a random card definition, optionally constrained to a rarity. */
export async function randomDefinition(tx: Prisma.TransactionClient, rarity?: string) {
  const where = rarity ? { rarity } : {};
  const count = await tx.cardDefinition.count({ where });
  if (count === 0) {
    if (rarity) return randomDefinition(tx); // fall back to any rarity
    return null;
  }
  return tx.cardDefinition.findFirst({ where, skip: Math.floor(Math.random() * count) });
}
