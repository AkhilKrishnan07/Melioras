// Repairing a worn/injured card to full durability — shared by /repair and the
// website. Spends Stardust with a conditional guard so the same balance can't
// pay for two repairs at once, and re-checks ownership inside the transaction.
import { normalizeCode } from './codes';
import { GAME } from './constants';
import { ensureUser, prisma } from './db';
import { isRealCardProtected, SANDBOX_PROTECT_MSG } from './sandbox';

class InsufficientFundsError extends Error {}

export interface RepairResult {
  ok: boolean;
  message: string;
  cost?: number;
}

export async function repairCard(userId: string, rawCode: string): Promise<RepairResult> {
  const code = normalizeCode(rawCode);
  await ensureUser(userId);

  const card = await prisma.card.findUnique({ where: { code }, include: { definition: true } });
  if (!card || card.ownerId !== userId) {
    return { ok: false, message: `You don't own a card with code \`${code}\`.` };
  }
  if (await isRealCardProtected(userId, card.sandboxed)) {
    return { ok: false, message: SANDBOX_PROTECT_MSG };
  }
  if (card.durability >= 100) {
    return { ok: false, message: `**${card.definition.name}** is already at full durability.` };
  }

  const cost = (100 - card.durability) * GAME.repairCostPerPoint;
  try {
    await prisma.$transaction(async (tx) => {
      const paid = await tx.user.updateMany({
        where: { id: userId, balance: { gte: cost } },
        data: { balance: { decrement: cost } },
      });
      if (paid.count === 0) throw new InsufficientFundsError();
      const repaired = await tx.card.updateMany({
        where: { id: card.id, ownerId: userId },
        data: { durability: 100 },
      });
      if (repaired.count === 0) throw new Error('Card changed owners mid-repair');
    });
  } catch (err) {
    if (err instanceof InsufficientFundsError) {
      return {
        ok: false,
        message:
          `Repairing **${card.definition.name}** costs ${GAME.dustSymbol} ${cost.toLocaleString()} ${GAME.dustName} — ` +
          `you can't afford it yet. Burn spare cards to earn ${GAME.dustName}.`,
      };
    }
    throw err;
  }

  return {
    ok: true,
    cost,
    message: `🔧 **${card.definition.name}** \`${card.code}\` repaired to full durability for ${GAME.dustSymbol} ${cost.toLocaleString()} ${GAME.dustName}!`,
  };
}
