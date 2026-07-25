// Async /battle challenges — the website equivalent of Discord's stateless
// challenge-message flow. Discord challenges live forever in a message's
// buttons (no DB row needed); the web has no persistent message to click, so
// a challenge is a BattleChallenge row instead, with an explicit expiry.
// Resolution reuses lib/battle.ts's resolveBattle() — identical guards,
// identical side-effects, whichever surface accepts the fight.
import { normalizeCode } from './codes';
import { GAME } from './constants';
import { ensureUser, prisma } from './db';
import { battleCooldownRemaining, resolveBattle, ResolvedBattle } from './battle';
import { isCardListed } from './market';
import { isSandbox } from './sandbox';
import { formatDuration } from './time';

export interface ChallengeReply {
  ok: boolean;
  message: string;
  challengeId?: string;
}

function expiry(): Date {
  return new Date(Date.now() + GAME.battleChallengeExpireMinutes * 60_000);
}

/** Mark any stale pending challenges for this pair of users as expired (lazy sweep, no cron). */
async function sweepExpired(userId: string): Promise<void> {
  await prisma.battleChallenge.updateMany({
    where: {
      status: 'pending',
      expiresAt: { lt: new Date() },
      OR: [{ challengerId: userId }, { opponentId: userId }],
    },
    data: { status: 'expired' },
  });
}

export async function createChallenge(challengerId: string, opponentId: string, rawCode: string): Promise<ChallengeReply> {
  if (opponentId === challengerId) return { ok: false, message: "You can't challenge yourself." };
  await sweepExpired(challengerId);

  const challenger = await ensureUser(challengerId);
  if (!(await isSandbox(challengerId))) {
    const cd = battleCooldownRemaining(challenger.lastBattle);
    if (cd > 0) return { ok: false, message: `You can battle again in ${formatDuration(cd)}.` };
  }

  const code = normalizeCode(rawCode);
  const card = await prisma.card.findUnique({ where: { code }, include: { definition: true } });
  if (!card || card.ownerId !== challengerId) return { ok: false, message: `You don't own a card with code \`${code}\`.` };
  if (card.durability <= 0) return { ok: false, message: `**${card.definition.name}** is injured — repair it first.` };
  if (await isCardListed(card.id)) return { ok: false, message: `**${card.definition.name}** is listed on the market — cancel the listing first.` };
  if ((await isSandbox(challengerId)) && !card.sandboxed) {
    return { ok: false, message: '🧪 In sandbox mode you must battle with a 🧪 sandbox card.' };
  }

  const existing = await prisma.battleChallenge.findFirst({
    where: { status: 'pending', challengerId, opponentId, challengerCode: code },
  });
  if (existing) return { ok: false, message: 'You already have a pending challenge to this player with this card.' };

  const created = await prisma.battleChallenge.create({
    data: { challengerId, opponentId, challengerCode: code, expiresAt: expiry() },
  });
  return { ok: true, challengeId: created.id, message: `⚔️ Challenge sent — **${card.definition.name}** awaits a response.` };
}

export async function cancelChallenge(userId: string, challengeId: string): Promise<ChallengeReply> {
  const updated = await prisma.battleChallenge.updateMany({
    where: { id: challengeId, challengerId: userId, status: 'pending' },
    data: { status: 'cancelled' },
  });
  if (updated.count === 0) return { ok: false, message: 'No pending challenge of yours with that ID.' };
  return { ok: true, message: 'Challenge cancelled.' };
}

export async function declineChallenge(userId: string, challengeId: string): Promise<ChallengeReply> {
  const updated = await prisma.battleChallenge.updateMany({
    where: { id: challengeId, opponentId: userId, status: 'pending' },
    data: { status: 'declined' },
  });
  if (updated.count === 0) return { ok: false, message: 'No pending challenge to you with that ID.' };
  return { ok: true, message: 'Challenge declined.' };
}

export interface AcceptReply extends ChallengeReply {
  battle?: ResolvedBattle;
}

/** Accept and resolve in one step — mirrors the Discord modal's accept-then-fight. */
export async function acceptChallenge(userId: string, challengeId: string, rawOpponentCode: string): Promise<AcceptReply> {
  const challenge = await prisma.battleChallenge.findUnique({ where: { id: challengeId } });
  if (!challenge) return { ok: false, message: 'That challenge no longer exists.' };
  if (challenge.opponentId !== userId) return { ok: false, message: 'This challenge is not yours to accept.' };
  if (challenge.status !== 'pending') return { ok: false, message: `This challenge is no longer open (${challenge.status}).` };
  if (challenge.expiresAt < new Date()) {
    await prisma.battleChallenge.update({ where: { id: challengeId }, data: { status: 'expired' } });
    return { ok: false, message: 'This challenge expired.' };
  }

  const opponentCode = normalizeCode(rawOpponentCode);
  const outcome = await resolveBattle(challenge.challengerId, challenge.challengerCode, challenge.opponentId, opponentCode);
  if (!outcome.ok) return { ok: false, message: outcome.message };

  const { battle } = outcome;
  const resultJson = JSON.stringify({
    log: battle.result.fullLog,
    a: { code: battle.challengerCard.code, name: battle.challengerCard.definition.name, printNumber: battle.challengerCard.printNumber, level: battle.challengerCard.level },
    b: { code: battle.opponentCard.code, name: battle.opponentCard.definition.name, printNumber: battle.opponentCard.printNumber, level: battle.opponentCard.level },
    aHpLeft: battle.result.aHpLeft,
    bHpLeft: battle.result.bHpLeft,
    aHpMax: battle.challengerStats.hp,
    bHpMax: battle.opponentStats.hp,
  });

  await prisma.battleChallenge.update({
    where: { id: challengeId },
    data: { status: 'resolved', opponentCode, winnerId: battle.winnerSide.userId, resultJson, resolvedAt: new Date() },
  });

  return { ok: true, battle, message: `🏆 ${battle.winnerSide.userId === userId ? 'You won' : 'You lost'}!` };
}

export interface ChallengeListing {
  incoming: Awaited<ReturnType<typeof prisma.battleChallenge.findMany>>;
  outgoing: Awaited<ReturnType<typeof prisma.battleChallenge.findMany>>;
  recent: Awaited<ReturnType<typeof prisma.battleChallenge.findMany>>;
}

export async function listMyChallenges(userId: string): Promise<ChallengeListing> {
  await sweepExpired(userId);
  const [incoming, outgoing, recent] = await Promise.all([
    prisma.battleChallenge.findMany({ where: { opponentId: userId, status: 'pending' }, orderBy: { createdAt: 'desc' } }),
    prisma.battleChallenge.findMany({ where: { challengerId: userId, status: 'pending' }, orderBy: { createdAt: 'desc' } }),
    prisma.battleChallenge.findMany({
      where: { status: 'resolved', OR: [{ challengerId: userId }, { opponentId: userId }] },
      orderBy: { resolvedAt: 'desc' },
      take: 10,
    }),
  ]);
  return { incoming, outgoing, recent };
}

export async function getChallenge(challengeId: string) {
  return prisma.battleChallenge.findUnique({ where: { id: challengeId } });
}
