// Ranked ladder math. Every player has a HIDDEN MMR (Elo-style rating) that
// tracks how good we actually think they are, and a VISIBLE rank tier derived
// from it — players see "Gold", never the number.
//
// Tier cutoffs are LEARNED, not fixed: a recompute step (lib/matchmaking +
// season ticker) nudges them toward target population percentiles so the tier
// distribution self-corrects — roughly Master top 1%, Diamond top 10%,
// Platinum top 20%, Gold top 50%, Silver top 70%, Bronze top 90%, and the
// bottom ~10% Unranked. rankFor() reads a small in-process cache of the current
// cutoffs (refreshed by refreshRankThresholds); everything downstream stays sync.
import { GAME } from './constants';
import { prisma } from './db';

export interface RankTier {
  name: string;
  emoji: string;
  minMmr: number; // the ACTIVE (learned) cutoff for this tier
  color: number;
}

export type TierKey = 'unranked' | 'bronze' | 'silver' | 'gold' | 'platinum' | 'diamond' | 'master';
export type TierThresholds = Record<Exclude<TierKey, 'unranked'>, number>;

interface TierDef {
  key: TierKey;
  name: string;
  emoji: string;
  color: number;
  seed: number; // fallback cutoff before enough data exists to learn from
}

// Ordered lowest → highest. `seed` values are the cold-start cutoffs used until
// the population is big enough (rankThresholdMinSample) to learn real ones.
export const TIER_DEFS: TierDef[] = [
  { key: 'unranked', name: 'Unranked', emoji: '🔘', color: 0x6b7280, seed: 0 },
  { key: 'bronze', name: 'Bronze', emoji: '🟤', color: 0xad8a56, seed: 900 },
  { key: 'silver', name: 'Silver', emoji: '⚪', color: 0xb4b4b4, seed: 1000 },
  { key: 'gold', name: 'Gold', emoji: '🟡', color: 0xf1c40f, seed: 1100 },
  { key: 'platinum', name: 'Platinum', emoji: '🔷', color: 0x2ecc9d, seed: 1300 },
  { key: 'diamond', name: 'Diamond', emoji: '💎', color: 0x3ec6ea, seed: 1500 },
  { key: 'master', name: 'Master', emoji: '👑', color: 0xe8425a, seed: 1700 },
];

/** Kept for callers/tests that list tier names in ladder order. */
export const RANK_TIERS = TIER_DEFS;

export const SEED_THRESHOLDS: TierThresholds = {
  bronze: 900,
  silver: 1000,
  gold: 1100,
  platinum: 1300,
  diamond: 1500,
  master: 1700,
};

// In-process cache of the current learned cutoffs. Refreshed on startup and by
// the season ticker; rankFor() reads it synchronously.
let activeThresholds: TierThresholds = { ...SEED_THRESHOLDS };

export function currentThresholds(): TierThresholds {
  return activeThresholds;
}

/** Map a hidden MMR to its visible tier using the given (or cached) cutoffs. */
export function rankForWith(mmr: number, thr: TierThresholds): RankTier {
  const cutoff: Record<TierKey, number> = { unranked: 0, ...thr };
  let chosen = TIER_DEFS[0];
  for (const def of TIER_DEFS) if (mmr >= cutoff[def.key]) chosen = def;
  return { name: chosen.name, emoji: chosen.emoji, color: chosen.color, minMmr: cutoff[chosen.key] };
}

export function rankFor(mmr: number): RankTier {
  return rankForWith(mmr, activeThresholds);
}

// ---------------------------------------------------------------------------
// Learning the cutoffs from the population
// ---------------------------------------------------------------------------

/** Value at quantile `q` (0..1) of an unsorted MMR sample. */
function quantile(mmrs: number[], q: number): number {
  if (mmrs.length === 0) return 0;
  const asc = [...mmrs].sort((a, b) => a - b);
  const idx = Math.min(asc.length - 1, Math.max(0, Math.floor((asc.length - 1) * q)));
  return asc[idx];
}

/** Target cutoffs implied purely by the sample's percentile boundaries. */
export function thresholdTargets(mmrs: number[]): TierThresholds {
  const p = GAME.rankTierPercentiles;
  return {
    bronze: quantile(mmrs, p.bronze),
    silver: quantile(mmrs, p.silver),
    gold: quantile(mmrs, p.gold),
    platinum: quantile(mmrs, p.platinum),
    diamond: quantile(mmrs, p.diamond),
    master: quantile(mmrs, p.master),
  };
}

/** EMA the current cutoffs toward the targets, then enforce non-decreasing order. */
export function blendThresholds(current: TierThresholds, target: TierThresholds, alpha: number): TierThresholds {
  const mix = (c: number, t: number) => Math.round(c * (1 - alpha) + t * alpha);
  const order: (keyof TierThresholds)[] = ['bronze', 'silver', 'gold', 'platinum', 'diamond', 'master'];
  const out = {} as TierThresholds;
  let floor = 0;
  for (const key of order) {
    const v = Math.max(floor, mix(current[key], target[key]));
    out[key] = v;
    floor = v; // a higher tier can never require less MMR than a lower one
  }
  return out;
}

async function loadRow(): Promise<TierThresholds> {
  const row = await prisma.rankThresholds.findUnique({ where: { id: 1 } });
  if (!row) return { ...SEED_THRESHOLDS };
  return { bronze: row.bronze, silver: row.silver, gold: row.gold, platinum: row.platinum, diamond: row.diamond, master: row.master };
}

/** Reload the cached cutoffs from the DB (call on startup + after a recompute). */
export async function refreshRankThresholds(): Promise<void> {
  activeThresholds = await loadRow();
}

/**
 * Recompute cutoffs from the current ranked population and persist them. Uses
 * this season's ranked players (rankedMatches resets each season). Below the
 * sample floor it just seeds the row so rankFor has something sane; it never
 * whipsaws on a handful of players.
 */
export async function recomputeRankThresholds(): Promise<TierThresholds> {
  const players = await prisma.user.findMany({ where: { rankedMatches: { gte: 1 } }, select: { mmr: true } });
  const mmrs = players.map((p) => p.mmr);

  const current = await loadRow();
  const next =
    mmrs.length >= GAME.rankThresholdMinSample ? blendThresholds(current, thresholdTargets(mmrs), GAME.rankThresholdEma) : current;

  await prisma.rankThresholds.upsert({
    where: { id: 1 },
    update: { ...next, sampleSize: mmrs.length, updatedAt: new Date() },
    create: { id: 1, ...next, sampleSize: mmrs.length },
  });
  activeThresholds = next;
  return next;
}

/** Standard Elo expected score for `a` against `b` (0..1). */
export function expectedScore(aMmr: number, bMmr: number): number {
  return 1 / (1 + Math.pow(10, (bMmr - aMmr) / 400));
}

/**
 * Points the winner gains (and the loser loses). Beating a stronger opponent
 * pays more; provisional players (few ranked games) move faster so they
 * calibrate quickly.
 */
export function mmrDelta(winnerMmr: number, loserMmr: number, kFactor: number, winnerMatches: number): number {
  const k = winnerMatches < GAME.rankedProvisionalMatches ? GAME.rankedKProvisional : kFactor;
  return Math.max(1, Math.round(k * (1 - expectedScore(winnerMmr, loserMmr))));
}

export function isProvisional(rankedMatches: number): boolean {
  return rankedMatches < GAME.rankedProvisionalMatches;
}
