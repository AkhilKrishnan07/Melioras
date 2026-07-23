// Condition upgrade — raise a card one condition tier (boosts Purity), paid in
// Stardust. Shared by /upgrade and the website. Conditional guards keep the
// spend and the tier bump atomic and ownership-safe.
import { normalizeCode } from './codes';
import { conditionInfo, nextCondition } from './condition';
import { GAME } from './constants';
import { ensureUser, prisma } from './db';
import { isRealCardProtected, SANDBOX_PROTECT_MSG } from './sandbox';
import { purityGrade } from './stats';

class InsufficientFundsError extends Error {}

export interface UpgradeResult {
  ok: boolean;
  message: string;
  cost?: number;
}

export async function upgradeCard(userId: string, rawCode: string): Promise<UpgradeResult> {
  const code = normalizeCode(rawCode);
  await ensureUser(userId);

  const card = await prisma.card.findUnique({ where: { code }, include: { definition: true } });
  if (!card || card.ownerId !== userId) return { ok: false, message: `You don't own a card with code \`${code}\`.` };
  if (await isRealCardProtected(userId, card.sandboxed)) return { ok: false, message: SANDBOX_PROTECT_MSG };

  const target = nextCondition(card.condition);
  if (!target) return { ok: false, message: `✨ **${card.definition.name}** is already Mint — it can't get any better.` };
  const cost = GAME.upgradeCost[target] ?? 0;

  try {
    await prisma.$transaction(async (tx) => {
      const paid = await tx.user.updateMany({
        where: { id: userId, balance: { gte: cost } },
        data: { balance: { decrement: cost } },
      });
      if (paid.count === 0) throw new InsufficientFundsError();
      const updated = await tx.card.updateMany({
        where: { id: card.id, ownerId: userId, condition: card.condition },
        data: { condition: target },
      });
      if (updated.count === 0) throw new Error('Card changed mid-upgrade — try again');
    });
  } catch (err) {
    if (err instanceof InsufficientFundsError) {
      return {
        ok: false,
        message:
          `Upgrading to **${conditionInfo(target).label}** costs ${GAME.dustSymbol} ${cost.toLocaleString()} ${GAME.dustName} — ` +
          `you can't afford it yet. Burn spare cards to earn ${GAME.dustName}.`,
      };
    }
    throw err;
  }

  const from = conditionInfo(card.condition);
  const to = conditionInfo(target);
  return {
    ok: true,
    cost,
    message:
      `✨ **${card.definition.name}** \`${card.code}\` upgraded: ${from.stars} ${from.label} → **${to.stars} ${to.label}** ` +
      `(Purity ${purityGrade(card.condition)} → **${purityGrade(target)}**) for ${GAME.dustSymbol} ${cost.toLocaleString()} ${GAME.dustName}.`,
  };
}
