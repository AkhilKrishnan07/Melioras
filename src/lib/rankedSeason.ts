// Ranked ladder seasons.
//
// Reward schedules are MODULAR, mirroring the cosmetics pattern: defaults and
// per-season overrides live in data/rankedSeasons.json (change an upcoming
// season's or event's rewards with a data edit — no code or schema change).
// When a season opens, the resolved schedule is snapshotted onto the season
// row, so editing the JSON never rewrites a season already in flight and past
// seasons keep an accurate record of what they paid.
//
// Finalization (single shard-0 ticker, claimed via conditional updateMany like
// clan war seasons):
//   1. snapshot final standings (players with >= minMatches) into
//      RankedSeasonResult — the archive behind podiums and admin history
//   2. pay rewards: everyone gets their TIER reward; top placements STACK a
//      placement bonus on top
//   3. soft-reset the ladder: mmr squashes toward 1000 by rankedSeasonCarryover,
//      seasonal W/L/matches reset to 0 (fresh calibration), peakMmr is lifetime
//   4. clear the queue (its MMR snapshots are stale) and open the next season
import * as fs from 'fs';
import * as path from 'path';
import { RankedSeason } from '@prisma/client';
import { GAME } from './constants';
import { prisma } from './db';
import { rankFor, recomputeRankThresholds } from './rank';

export interface RewardBundle {
  tickets?: number;
  dust?: number;
  gems?: number;
}

export interface PlacementReward extends RewardBundle {
  upTo: number; // applies to final ranks 1..upTo (first matching bracket wins)
}

export interface SeasonSchedule {
  name: string;
  lengthDays: number;
  minMatches: number;
  placementRewards: PlacementReward[];
  tierRewards: Record<string, RewardBundle>;
}

interface RegistryFile {
  default: Omit<SeasonSchedule, 'name'> & { nameTemplate: string };
  overrides?: Record<string, Partial<Omit<SeasonSchedule, 'name'>> & { name?: string; nameTemplate?: string }>;
}

let registry: RegistryFile | null = null;

function loadRegistry(): RegistryFile {
  if (!registry) {
    registry = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), 'data', 'rankedSeasons.json'), 'utf-8'),
    ) as RegistryFile;
  }
  return registry;
}

/** Merge a per-season override over the default schedule (pure, for tests). */
export function mergeSchedule(
  base: RegistryFile['default'],
  override: NonNullable<RegistryFile['overrides']>[string] | undefined,
  seasonNumber: number,
): SeasonSchedule {
  const merged = { ...base, ...override };
  const name = override?.name ?? merged.nameTemplate.replace('{n}', String(seasonNumber));
  return {
    name,
    lengthDays: merged.lengthDays,
    minMatches: merged.minMatches,
    placementRewards: merged.placementRewards,
    tierRewards: merged.tierRewards,
  };
}

/** The reward schedule season `number` opens with (default + its override). */
export function scheduleForSeason(number: number): SeasonSchedule {
  const reg = loadRegistry();
  return mergeSchedule(reg.default, reg.overrides?.[String(number)], number);
}

export function rewardForPlacement(schedule: SeasonSchedule, rank: number): RewardBundle | null {
  const brackets = [...schedule.placementRewards].sort((a, b) => a.upTo - b.upTo);
  return brackets.find((b) => rank <= b.upTo) ?? null;
}

export function describeBundle(b: RewardBundle): string {
  const parts: string[] = [];
  if (b.tickets) parts.push(`${GAME.ticketSymbol} ${b.tickets}`);
  if (b.dust) parts.push(`${GAME.dustSymbol} ${b.dust.toLocaleString()}`);
  if (b.gems) parts.push(`${GAME.gemSymbol} ${b.gems}`);
  return parts.join(' · ') || 'nothing';
}

export function parseSeasonSchedule(season: RankedSeason): SeasonSchedule {
  return JSON.parse(season.rewardsJson) as SeasonSchedule;
}

// ---------------------------------------------------------------------------
// Ticker
// ---------------------------------------------------------------------------

const TICK_MS = 60_000;

export function startRankedSeasonTicker(): void {
  const tickSafely = () => void tick().catch((err) => console.error('Ranked season ticker error:', err));
  tickSafely();
  setInterval(tickSafely, TICK_MS);
}

async function tick(): Promise<void> {
  const season = await prisma.rankedSeason.findFirst({ where: { finalized: false }, orderBy: { number: 'desc' } });
  if (!season) {
    await openNextRankedSeason();
    return;
  }
  // Re-learn the visible tier cutoffs from the current ranked population so the
  // rank distribution self-corrects toward the target percentiles over time.
  await recomputeRankThresholds().catch((err) => console.error('Threshold recompute error:', err));
  if (season.endsAt > new Date()) return;

  // Claim finalization atomically — first process to flip the flag wins.
  const claimed = await prisma.rankedSeason.updateMany({
    where: { id: season.id, finalized: false },
    data: { finalized: true },
  });
  if (claimed.count === 0) return;

  await finalizeRankedSeason(season);
  await openNextRankedSeason();
  console.log(`Ranked season ${season.number} (“${season.name}”) finalized.`);
}

export async function openNextRankedSeason(): Promise<RankedSeason | null> {
  const latest = await prisma.rankedSeason.findFirst({ orderBy: { number: 'desc' } });
  const number = (latest?.number ?? 0) + 1;
  const schedule = scheduleForSeason(number);
  try {
    return await prisma.rankedSeason.create({
      data: {
        number,
        name: schedule.name,
        endsAt: new Date(Date.now() + schedule.lengthDays * 24 * 60 * 60 * 1000),
        rewardsJson: JSON.stringify(schedule),
      },
    });
  } catch {
    return null; // unique(number) collision — another process opened it first
  }
}

/**
 * Snapshot standings, pay rewards per the season's snapshotted schedule, and
 * soft-reset the ladder. Exported for the season ticker and e2e tests.
 */
export async function finalizeRankedSeason(season: RankedSeason): Promise<void> {
  const schedule = parseSeasonSchedule(season);

  const standings = await prisma.user.findMany({
    where: { rankedMatches: { gte: schedule.minMatches } },
    orderBy: [{ mmr: 'desc' }, { rankedWins: 'desc' }],
    select: { id: true, mmr: true, rankedWins: true, rankedLosses: true },
  });

  await prisma.$transaction(async (tx) => {
    // 1. Archive final standings
    if (standings.length > 0) {
      await tx.rankedSeasonResult.createMany({
        data: standings.map((u, i) => ({
          seasonId: season.id,
          userId: u.id,
          rank: i + 1,
          mmr: u.mmr,
          tier: rankFor(u.mmr).name,
          wins: u.rankedWins,
          losses: u.rankedLosses,
        })),
      });
    }

    // 2. Tier rewards — batched per tier
    const byTier = new Map<string, string[]>();
    for (const u of standings) {
      const tier = rankFor(u.mmr).name;
      byTier.set(tier, [...(byTier.get(tier) ?? []), u.id]);
    }
    for (const [tier, userIds] of byTier) {
      const reward = schedule.tierRewards[tier];
      if (!reward || userIds.length === 0) continue;
      await tx.user.updateMany({
        where: { id: { in: userIds } },
        data: {
          tickets: { increment: reward.tickets ?? 0 },
          balance: { increment: reward.dust ?? 0 },
          gems: { increment: reward.gems ?? 0 },
        },
      });
    }

    // 2b. Placement bonuses stack on top for the top finishers
    for (let i = 0; i < standings.length; i++) {
      const bonus = rewardForPlacement(schedule, i + 1);
      if (!bonus) break; // standings are ordered — past the last bracket, nobody else qualifies
      await tx.user.update({
        where: { id: standings[i].id },
        data: {
          tickets: { increment: bonus.tickets ?? 0 },
          balance: { increment: bonus.dust ?? 0 },
          gems: { increment: bonus.gems ?? 0 },
        },
      });
    }

    // 3. Soft reset for EVERYONE who played (even below minMatches): squash
    //    MMR toward 1000, zero the seasonal record so next season recalibrates.
    const carry = GAME.rankedSeasonCarryover;
    // Quoted camelCase columns: required on PostgreSQL, harmless on SQLite
    await tx.$executeRaw`
      UPDATE "User"
      SET "mmr" = 1000 + CAST(("mmr" - 1000) * ${carry} AS INTEGER),
          "rankedWins" = 0, "rankedLosses" = 0, "rankedMatches" = 0
      WHERE "rankedMatches" > 0`;

    // 4. Queued entries carry stale MMR snapshots — clear them
    await tx.rankedQueue.deleteMany({});
  });
}

/** Current (open) season, or null between ticks. */
export async function currentRankedSeason(): Promise<RankedSeason | null> {
  return prisma.rankedSeason.findFirst({ where: { finalized: false }, orderBy: { number: 'desc' } });
}
