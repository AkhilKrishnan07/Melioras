// The sandbox realm: flagged testers toggle it with /sandbox. Everything
// gained inside is isolated and rolled back on exit:
//
//   enter  → snapshot real wallet, banner, and cooldown timers
//   during → minted cards are tagged `sandboxed` (and don't consume real
//            version numbers); real cards are read-only; trades and clan
//            management are blocked; battles only pair sandbox users
//   exit   → sandbox cards deleted, frames/banners bought during the session
//            rolled back, snapshot restored
//
// Admin "sandbox" flag on User = ELIGIBILITY. `sandboxActive` = in the realm.
// Bot admins (BOT_ADMINS env) are ALWAYS eligible without needing the flag.
import { isBotAdmin } from '../config';
import { prisma } from './db';

/** Eligible to use the sandbox? Bot admins always are; others need the flag. */
export function isSandboxEligible(userId: string, flagged: boolean): boolean {
  return flagged || isBotAdmin(userId);
}

const CACHE_TTL_MS = 10_000;
const activeCache = new Map<string, { value: boolean; at: number }>();

/** Is this user currently inside the sandbox realm? (all cooldowns skipped) */
export async function isSandbox(userId: string): Promise<boolean> {
  const cached = activeCache.get(userId);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.value;
  const row = await prisma.user.findUnique({ where: { id: userId }, select: { sandboxActive: true } });
  const value = row?.sandboxActive ?? false;
  activeCache.set(userId, { value, at: Date.now() });
  return value;
}

interface Snapshot {
  tickets: number;
  balance: number;
  gems: number;
  bannerSlug: string | null;
  lastDaily: string | null;
  lastGrab: string | null;
  lastBattle: string | null;
}

export type EnterResult = 'ok' | 'not-eligible' | 'already-active';

export async function enterSandbox(userId: string): Promise<EnterResult> {
  const user = await prisma.user.upsert({ where: { id: userId }, update: {}, create: { id: userId } });
  if (!isSandboxEligible(userId, user.sandbox)) return 'not-eligible';
  if (user.sandboxActive) return 'already-active';

  const snapshot: Snapshot = {
    tickets: user.tickets,
    balance: user.balance,
    gems: user.gems,
    bannerSlug: user.bannerSlug,
    lastDaily: user.lastDaily?.toISOString() ?? null,
    lastGrab: user.lastGrab?.toISOString() ?? null,
    lastBattle: user.lastBattle?.toISOString() ?? null,
  };
  await prisma.user.update({
    where: { id: userId },
    data: { sandboxActive: true, sandboxSince: new Date(), sandboxSnapshot: JSON.stringify(snapshot) },
  });
  activeCache.set(userId, { value: true, at: Date.now() });
  return 'ok';
}

export type ExitResult = { removedCards: number } | 'not-active';

export async function exitSandbox(userId: string): Promise<ExitResult> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user?.sandboxActive) return 'not-active';

  const snapshot: Partial<Snapshot> = user.sandboxSnapshot ? JSON.parse(user.sandboxSnapshot) : {};

  const removedCards = await prisma.$transaction(async (tx) => {
    // Unhook any frames sitting on soon-to-be-deleted sandbox cards
    await tx.userFrame.updateMany({
      where: { card: { ownerId: userId, sandboxed: true } },
      data: { cardId: null },
    });
    const removed = await tx.card.deleteMany({ where: { ownerId: userId, sandboxed: true } });

    // Roll back cosmetics acquired during the session (deleting sandbox cards
    // above already detached any dyes on them via onDelete:SetNull, so
    // test dyes here are the unapplied/leftover ones)
    if (user.sandboxSince) {
      await tx.userFrame.deleteMany({ where: { userId, createdAt: { gt: user.sandboxSince } } });
      await tx.userBanner.deleteMany({ where: { userId, createdAt: { gt: user.sandboxSince } } });
    }
    // Sandbox dyes carry an explicit `sandboxed` tag (set at roll time); the
    // createdAt window is kept as a belt-and-suspenders fallback.
    await tx.dye.deleteMany({
      where: {
        ownerId: userId,
        OR: [
          { sandboxed: true },
          ...(user.sandboxSince ? [{ createdAt: { gt: user.sandboxSince } }] : []),
        ],
      },
    });

    await tx.user.update({
      where: { id: userId },
      data: {
        tickets: snapshot.tickets ?? 0,
        balance: snapshot.balance ?? 0,
        gems: snapshot.gems ?? 0,
        bannerSlug: snapshot.bannerSlug ?? null,
        lastDaily: snapshot.lastDaily ? new Date(snapshot.lastDaily) : null,
        lastGrab: snapshot.lastGrab ? new Date(snapshot.lastGrab) : null,
        lastBattle: snapshot.lastBattle ? new Date(snapshot.lastBattle) : null,
        sandboxActive: false,
        sandboxSince: null,
        sandboxSnapshot: null,
      },
    });
    return removed.count;
  });

  activeCache.set(userId, { value: false, at: Date.now() });
  return { removedCards };
}

/** Admin toggle (panel). Revoking eligibility force-exits an active session. */
export async function setSandboxEligibility(userId: string, eligible: boolean): Promise<void> {
  if (!eligible) await exitSandbox(userId);
  await prisma.user.upsert({
    where: { id: userId },
    update: { sandbox: eligible },
    create: { id: userId, sandbox: eligible },
  });
}

/**
 * True when a sandbox-active user is trying to mutate a REAL card — those are
 * read-only inside the realm so sandbox currency can never alter real assets.
 */
export async function isRealCardProtected(userId: string, cardSandboxed: boolean): Promise<boolean> {
  if (cardSandboxed) return false;
  return isSandbox(userId);
}

export const SANDBOX_PROTECT_MSG =
  "🧪 You're in sandbox mode — real cards are read-only here. Use a 🧪 sandbox card, or `/sandbox off` to exit.";
