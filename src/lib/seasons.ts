// Weekly clan war seasons.
//
// A single ticker (only on shard 0 — guilds on other shards still write war
// points to the same DB) checks every minute:
//   - no open season? → open one
//   - open season past endsAt? → finalize: snapshot top clans into WarResult,
//     pay every member of the top 3 clans, reset all scores, open next season
//
// Finalization is claimed with a conditional updateMany, so even if multiple
// processes race, exactly one performs the payout.
import { WarSeason } from '@prisma/client';
import { GAME } from './constants';
import { prisma } from './db';

const TICK_MS = 60_000;

export function startSeasonTicker(): void {
  const tickSafely = () => void tick().catch((err) => console.error('Season ticker error:', err));
  tickSafely();
  setInterval(tickSafely, TICK_MS);
}

async function tick(): Promise<void> {
  const season = await prisma.warSeason.findFirst({
    where: { finalized: false },
    orderBy: { number: 'desc' },
  });

  if (!season) {
    await openNextSeason();
    return;
  }
  if (season.endsAt > new Date()) return;

  // Claim finalization atomically — first process to flip the flag wins.
  const claimed = await prisma.warSeason.updateMany({
    where: { id: season.id, finalized: false },
    data: { finalized: true },
  });
  if (claimed.count === 0) return;

  await finalizeSeason(season);
  await openNextSeason();
  console.log(`Clan war season ${season.number} finalized.`);
}

async function openNextSeason(): Promise<void> {
  const latest = await prisma.warSeason.findFirst({ orderBy: { number: 'desc' } });
  const number = (latest?.number ?? 0) + 1;
  try {
    await prisma.warSeason.create({
      data: {
        number,
        endsAt: new Date(Date.now() + GAME.seasonLengthDays * 24 * 60 * 60 * 1000),
      },
    });
    console.log(`Clan war season ${number} started.`);
  } catch {
    // unique(number) collision — another process opened it first; fine
  }
}

async function finalizeSeason(season: WarSeason): Promise<void> {
  const standings = await prisma.clan.findMany({
    where: { warPoints: { gt: 0 } },
    orderBy: { warPoints: 'desc' },
    take: 10,
    include: { members: true },
  });

  await prisma.$transaction(async (tx) => {
    for (let i = 0; i < standings.length; i++) {
      const clan = standings[i];
      await tx.warResult.create({
        data: { seasonId: season.id, rank: i + 1, clanName: clan.name, points: clan.warPoints },
      });
      const rewardTickets = GAME.seasonRewardTickets[i];
      const rewardGems = GAME.seasonRewardGems[i];
      if ((rewardTickets || rewardGems) && clan.members.length > 0) {
        await tx.user.updateMany({
          where: { id: { in: clan.members.map((m) => m.userId) } },
          data: {
            tickets: { increment: rewardTickets ?? 0 },
            gems: { increment: rewardGems ?? 0 },
          },
        });
      }
    }
    await tx.clan.updateMany({ data: { warPoints: 0 } });
    await tx.clanMember.updateMany({ data: { points: 0 } });
  });
}

export interface SeasonStandings {
  season: WarSeason | null;
  topClans: { name: string; warPoints: number }[];
  lastWinner: { clanName: string; points: number; seasonNumber: number } | null;
}

/** Data for the /clan war embed. */
export async function getSeasonStandings(): Promise<SeasonStandings> {
  const season = await prisma.warSeason.findFirst({
    where: { finalized: false },
    orderBy: { number: 'desc' },
  });
  const topClans = await prisma.clan.findMany({
    where: { warPoints: { gt: 0 } },
    orderBy: { warPoints: 'desc' },
    take: 10,
    select: { name: true, warPoints: true },
  });
  const lastResult = await prisma.warResult.findFirst({
    where: { rank: 1 },
    orderBy: { seasonId: 'desc' },
    include: { season: true },
  });
  return {
    season,
    topClans,
    lastWinner: lastResult
      ? { clanName: lastResult.clanName, points: lastResult.points, seasonNumber: lastResult.season.number }
      : null,
  };
}
