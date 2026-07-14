// Ranked ladder math. Every player has a HIDDEN MMR (Elo-style rating) that
// tracks how good we actually think they are, and a VISIBLE rank tier derived
// from it — players see "Gold", never the number.
import { GAME } from './constants';

export interface RankTier {
  name: string;
  emoji: string;
  minMmr: number;
  color: number;
}

// Ordered lowest → highest. Tier floors are tuned around the 1000 start.
export const RANK_TIERS: RankTier[] = [
  { name: 'Bronze', emoji: '🟤', minMmr: 0, color: 0xad8a56 },
  { name: 'Silver', emoji: '⚪', minMmr: 900, color: 0xb4b4b4 },
  { name: 'Gold', emoji: '🟡', minMmr: 1100, color: 0xf1c40f },
  { name: 'Platinum', emoji: '🔷', minMmr: 1300, color: 0x2ecc9d },
  { name: 'Diamond', emoji: '💎', minMmr: 1500, color: 0x3ec6ea },
  { name: 'Master', emoji: '👑', minMmr: 1700, color: 0xe8425a },
];

export function rankFor(mmr: number): RankTier {
  let tier = RANK_TIERS[0];
  for (const t of RANK_TIERS) if (mmr >= t.minMmr) tier = t;
  return tier;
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
