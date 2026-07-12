// The ban list, backed by the DB so it applies across restarts and every
// shard. A short-lived cache keeps the per-interaction cost near zero.
// (Sandbox mode lives in lib/sandbox.ts.)
import { prisma } from './db';

const BAN_TTL_MS = 30_000;

const banCache = new Map<string, { banned: boolean; at: number }>();

export async function isBanned(userId: string): Promise<boolean> {
  const cached = banCache.get(userId);
  if (cached && Date.now() - cached.at < BAN_TTL_MS) return cached.banned;
  const row = await prisma.bannedUser.findUnique({ where: { userId } });
  const banned = Boolean(row);
  banCache.set(userId, { banned, at: Date.now() });
  return banned;
}

export async function banUser(userId: string, reason?: string): Promise<void> {
  await prisma.bannedUser.upsert({
    where: { userId },
    update: { reason: reason ?? null },
    create: { userId, reason: reason ?? null },
  });
  banCache.set(userId, { banned: true, at: Date.now() });
}

export async function unbanUser(userId: string): Promise<void> {
  await prisma.bannedUser.deleteMany({ where: { userId } });
  banCache.set(userId, { banned: false, at: Date.now() });
}
