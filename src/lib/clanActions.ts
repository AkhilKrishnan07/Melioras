// Clan create / join / leave — shared by /clan and the website. Membership is
// real-economy state, so all three are blocked inside the sandbox (same rule
// the /clan command enforced). Views (info / leaderboard / war) stay in their
// respective command/lib since they only read.
import { GAME } from './constants';
import { ensureUser, prisma } from './db';
import { isSandbox } from './sandbox';

export interface ClanReply {
  ok: boolean;
  message: string;
}

class InsufficientFundsError extends Error {}

export const CLAN_NAME_PATTERN = /^[\w '\-]{3,24}$/;
const SANDBOX_MSG = '🧪 Clan management is disabled in sandbox mode — exit the sandbox first.';

export async function createClan(userId: string, rawName: string): Promise<ClanReply> {
  await ensureUser(userId);
  if (await isSandbox(userId)) return { ok: false, message: SANDBOX_MSG };

  const name = rawName.trim();
  if (!CLAN_NAME_PATTERN.test(name)) {
    return { ok: false, message: 'Clan names must be 3–24 characters: letters, numbers, spaces, hyphens, apostrophes.' };
  }
  if (await prisma.clanMember.findUnique({ where: { userId } })) {
    return { ok: false, message: 'You are already in a clan — leave it first.' };
  }
  if (await prisma.clan.findUnique({ where: { name } })) {
    return { ok: false, message: `A clan named **${name}** already exists.` };
  }

  try {
    await prisma.$transaction(async (tx) => {
      const paid = await tx.user.updateMany({
        where: { id: userId, tickets: { gte: GAME.clanCreateCostTickets } },
        data: { tickets: { decrement: GAME.clanCreateCostTickets } },
      });
      if (paid.count === 0) throw new InsufficientFundsError();
      const created = await tx.clan.create({ data: { name, leaderId: userId } });
      await tx.clanMember.create({ data: { userId, clanId: created.id } });
    });
  } catch (err) {
    if (err instanceof InsufficientFundsError) {
      return { ok: false, message: `Founding a clan costs ${GAME.ticketSymbol} ${GAME.clanCreateCostTickets} ${GAME.ticketName}.` };
    }
    throw err;
  }
  return { ok: true, message: `🏯 Clan **${name}** founded! Recruit members by sharing the name.` };
}

export async function joinClan(userId: string, rawName: string): Promise<ClanReply> {
  await ensureUser(userId);
  if (await isSandbox(userId)) return { ok: false, message: SANDBOX_MSG };

  const name = rawName.trim();
  if (await prisma.clanMember.findUnique({ where: { userId } })) {
    return { ok: false, message: 'You are already in a clan — leave it first.' };
  }
  const target = await prisma.clan.findUnique({ where: { name } });
  if (!target) return { ok: false, message: `No clan named **${name}** (names are case-sensitive).` };
  await prisma.clanMember.create({ data: { userId, clanId: target.id } });
  return { ok: true, message: `🏯 Joined **${target.name}**! Win duels to earn war points.` };
}

export async function leaveClan(userId: string): Promise<ClanReply> {
  await ensureUser(userId);
  if (await isSandbox(userId)) return { ok: false, message: SANDBOX_MSG };

  const membership = await prisma.clanMember.findUnique({ where: { userId }, include: { clan: true } });
  if (!membership) return { ok: false, message: 'You are not in a clan.' };

  await prisma.$transaction(async (tx) => {
    await tx.clanMember.delete({ where: { userId } });
    if (membership.clan.leaderId === userId) {
      // Leadership passes to the oldest remaining member, or the clan folds.
      const successor = await tx.clanMember.findFirst({ where: { clanId: membership.clanId }, orderBy: { joinedAt: 'asc' } });
      if (successor) {
        await tx.clan.update({ where: { id: membership.clanId }, data: { leaderId: successor.userId } });
      } else {
        await tx.clan.delete({ where: { id: membership.clanId } });
      }
    }
  });
  return { ok: true, message: `You left **${membership.clan.name}**.` };
}
