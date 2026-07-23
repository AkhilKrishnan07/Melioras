// Ranked matchmaking.
//
// Players join a global queue (/ranked join) with a card; a single ticker on
// shard 0 pairs entries with similar HIDDEN MMR and resolves each pairing
// headlessly through the auto-battle engine (battle.ts simulate) — no live
// input needed, so matches complete the moment a fair opponent exists.
//
// Fairness vs speed is SELF-TUNING: each pairing starts from an MMR window
// (MatchmakingConfig.baseWindow) that widens the longer a player waits. Every
// GAME.mmTuneEveryMatches completed matches the tuner looks at real outcomes —
// queue waits, blowout rate, and how often the Elo favorite actually won — and
// nudges baseWindow/kFactor accordingly. Every match is also logged in full
// (RankedMatch) so a heavier ML matchmaking model can be trained on it later.
//
// Ranked battles do NOT wear durability (injured cards can't queue, but a
// match never injures one) — the stakes are rating, not repair bills.
import { Client, EmbedBuilder, Routes } from 'discord.js';
import { MatchmakingConfig } from '@prisma/client';
import { BattleCard, simulate } from './battle';
import { normalizeCode } from './codes';
import { panelConfig } from '../config';
import { GAME } from './constants';
import { ensureUser, prisma } from './db';
import { isCardListed } from './market';
import { expectedScore, isProvisional, mmrDelta, rankFor } from './rank';
import { renderDropRow } from './render';
import { isSandbox } from './sandbox';
import { computeStats } from './stats';

// ---------------------------------------------------------------------------
// Pure pairing + tuning logic (exported so e2e tests can drive it directly)
// ---------------------------------------------------------------------------

export interface QueuedPlayer {
  userId: string;
  mmr: number;
  joinedAt: Date;
}

export interface Pairing<T extends QueuedPlayer> {
  a: T;
  b: T;
  windowUsed: number;
}

/** MMR acceptance window for someone who has waited `waitSec`. */
export function windowFor(waitSec: number, baseWindow: number): number {
  return Math.min(GAME.mmMaxWindow, Math.round(baseWindow + (waitSec / 60) * GAME.mmWindowGrowthPerMin));
}

/**
 * Greedy pairing: longest-waiting player picks first, taking the closest-MMR
 * candidate whose gap fits inside either side's window (a patient player's
 * widened window can pull in a newcomer). Immediate rematches are avoided
 * unless the rematch is the only option.
 */
export function pairEntries<T extends QueuedPlayer>(
  entries: T[],
  baseWindow: number,
  now: Date,
  lastOpponent?: Map<string, string>,
): Pairing<T>[] {
  const byWait = [...entries].sort((x, y) => x.joinedAt.getTime() - y.joinedAt.getTime());
  const waitSec = (e: QueuedPlayer) => Math.max(0, (now.getTime() - e.joinedAt.getTime()) / 1000);
  const used = new Set<string>();
  const pairs: Pairing<T>[] = [];

  for (const seeker of byWait) {
    if (used.has(seeker.userId)) continue;
    const seekerWindow = windowFor(waitSec(seeker), baseWindow);

    let best: T | null = null;
    let bestGap = Number.POSITIVE_INFINITY;
    let bestWindow = 0;
    let bestIsRematch = false;

    for (const cand of byWait) {
      if (cand.userId === seeker.userId || used.has(cand.userId)) continue;
      const gap = Math.abs(cand.mmr - seeker.mmr);
      const window = Math.max(seekerWindow, windowFor(waitSec(cand), baseWindow));
      if (gap > window) continue;
      const isRematch =
        lastOpponent?.get(seeker.userId) === cand.userId || lastOpponent?.get(cand.userId) === seeker.userId;
      const better =
        best === null || (bestIsRematch && !isRematch) || (bestIsRematch === isRematch && gap < bestGap);
      if (better) {
        best = cand;
        bestGap = gap;
        bestWindow = window;
        bestIsRematch = isRematch;
      }
    }

    if (best) {
      used.add(seeker.userId);
      used.add(best.userId);
      pairs.push({ a: seeker, b: best, windowUsed: bestWindow });
    }
  }
  return pairs;
}

export interface TuneMatch {
  aId: string;
  aMmr: number;
  bMmr: number;
  winnerId: string;
  marginPct: number;
  waitSecA: number;
  waitSecB: number;
}

export interface TuneResult {
  baseWindow: number;
  kFactor: number;
  notes: string[];
}

// Hard bounds the tuner may never leave, whatever the feedback says.
const TUNE_WINDOW_MIN = 40;
const TUNE_WINDOW_MAX = 400;
const TUNE_K_MIN = 16;
const TUNE_K_MAX = 48;

/**
 * The self-tuning step. Reads recent completed matches and nudges:
 *  - baseWindow: widen when players wait too long, narrow when loose pairing
 *    produces too many one-sided stomps. Wait time wins ties — a fast queue
 *    matters more than a perfect one.
 *  - kFactor: "surprise" is how much probability Elo gave the player who then
 *    LOST (mean of 1 − expected(winner)). ≈0.5 means ratings predict nothing
 *    (coin flip) → raise K so ratings adapt faster; low surprise means ratings
 *    are calibrated → lower K for stability.
 */
export function computeTune(recent: TuneMatch[], current: { baseWindow: number; kFactor: number }): TuneResult {
  const notes: string[] = [];
  let { baseWindow, kFactor } = current;
  if (recent.length === 0) return { baseWindow, kFactor, notes };

  const waits = recent.flatMap((m) => [m.waitSecA, m.waitSecB]);
  const avgWait = waits.reduce((s, w) => s + w, 0) / waits.length;
  const blowoutRate = recent.filter((m) => m.marginPct >= GAME.mmBlowoutMarginPct).length / recent.length;
  const surprise =
    recent.reduce((s, m) => {
      const winnerMmr = m.winnerId === m.aId ? m.aMmr : m.bMmr;
      const loserMmr = m.winnerId === m.aId ? m.bMmr : m.aMmr;
      return s + (1 - expectedScore(winnerMmr, loserMmr));
    }, 0) / recent.length;

  if (avgWait > GAME.mmTargetWaitSec) {
    baseWindow = Math.min(TUNE_WINDOW_MAX, Math.round(baseWindow * 1.15));
    notes.push(`avg wait ${Math.round(avgWait)}s > ${GAME.mmTargetWaitSec}s target → widen window to ${baseWindow}`);
  } else if (blowoutRate > 0.35) {
    baseWindow = Math.max(TUNE_WINDOW_MIN, Math.round(baseWindow * 0.85));
    notes.push(`${Math.round(blowoutRate * 100)}% blowouts → narrow window to ${baseWindow}`);
  }

  if (surprise > 0.45) {
    kFactor = Math.min(TUNE_K_MAX, kFactor + 4);
    notes.push(`surprise ${surprise.toFixed(2)} (ratings uncalibrated) → K up to ${kFactor}`);
  } else if (surprise < 0.3) {
    kFactor = Math.max(TUNE_K_MIN, kFactor - 2);
    notes.push(`surprise ${surprise.toFixed(2)} (ratings stable) → K down to ${kFactor}`);
  }

  return { baseWindow, kFactor, notes };
}

// ---------------------------------------------------------------------------
// Queue management (called by /ranked)
// ---------------------------------------------------------------------------

export interface QueueReply {
  ok: boolean;
  message: string;
}

/**
 * Where a queue entry came from. Discord joins remember the channel so the
 * result can be announced there; web joins have no channel — results go to
 * the website's match page plus a best-effort DM.
 */
export type QueueOrigin =
  | { kind: 'discord'; guildId: string; channelId: string }
  | { kind: 'web' };

export async function joinQueue(userId: string, rawCode: string, origin: QueueOrigin): Promise<QueueReply> {
  const code = normalizeCode(rawCode);
  const user = await ensureUser(userId);
  const guildId = origin.kind === 'discord' ? origin.guildId : null;
  const channelId = origin.kind === 'discord' ? origin.channelId : null;

  if (await isSandbox(userId)) {
    return { ok: false, message: '🧪 Ranked is disabled inside the sandbox — /sandbox exit first.' };
  }

  const card = await prisma.card.findUnique({ where: { code }, include: { definition: true } });
  if (!card || card.ownerId !== userId) {
    return { ok: false, message: `You don't own a card with code \`${code}\`. Check /collection.` };
  }
  if (card.sandboxed) {
    return { ok: false, message: '🧪 Sandbox cards can\'t enter ranked — queue with a real card.' };
  }
  if (card.durability <= 0) {
    return { ok: false, message: `**${card.definition.name}** is injured (0% durability) — /repair it first.` };
  }
  if (await isCardListed(card.id)) {
    return { ok: false, message: `**${card.definition.name}** is listed on the market — /market cancel it before queueing.` };
  }

  const existing = await prisma.rankedQueue.findUnique({ where: { userId } });
  if (existing) {
    // Already waiting — treat a second join as switching fighters.
    await prisma.rankedQueue.update({ where: { userId }, data: { cardId: card.id, guildId, channelId } });
    return { ok: true, message: `🔁 Switched your queued fighter to **${card.definition.name}** \`${card.code}\`.` };
  }

  await prisma.rankedQueue.create({
    data: { userId, cardId: card.id, mmr: user.mmr, guildId, channelId },
  });
  const tier = rankFor(user.mmr);
  const resultLine =
    origin.kind === 'web'
      ? `You'll be matched with a similar-rank opponent — results appear on the website and via DM.`
      : `You'll be matched with a similar-rank opponent — the result is announced here automatically.`;
  return {
    ok: true,
    message:
      `⚔️ **${card.definition.name}** \`${card.code}\` entered the ranked queue! ` +
      `(${tier.emoji} ${tier.name}${isProvisional(user.rankedMatches) ? ' · calibrating' : ''})\n` +
      resultLine,
  };
}

export async function leaveQueue(userId: string): Promise<QueueReply> {
  const removed = await prisma.rankedQueue.deleteMany({ where: { userId } });
  return removed.count > 0
    ? { ok: true, message: '🚪 You left the ranked queue.' }
    : { ok: false, message: "You're not in the ranked queue." };
}

export async function queueStatus(userId: string): Promise<QueueReply> {
  const entry = await prisma.rankedQueue.findUnique({ where: { userId } });
  if (!entry) return { ok: false, message: "You're not in the ranked queue. Join with /ranked join." };
  const cfg = await ensureConfig();
  const waitSec = Math.round((Date.now() - entry.joinedAt.getTime()) / 1000);
  const size = await prisma.rankedQueue.count();
  return {
    ok: true,
    message:
      `⏳ In queue for **${waitSec}s** (${size} player${size === 1 ? '' : 's'} queued). ` +
      `Your match window widens the longer you wait — current search width: ${windowFor(waitSec, cfg.baseWindow)} MMR.`,
  };
}

/** Live queue size — powers the website's ranked panel + 10s poll. Count only:
 * no consumer reads individual entries, and this runs per open tab per poll. */
export async function queueOverview(): Promise<{ size: number }> {
  return { size: await prisma.rankedQueue.count() };
}

// ---------------------------------------------------------------------------
// Match history views. One query feeds both audiences: the public/compact
// rendering (tiers + margin words, MMR hidden) and the admin one (raw MMR).
// ---------------------------------------------------------------------------

export interface HistoryRow {
  won: boolean;
  opponentId: string;
  myMmr: number; // rating BEFORE the match — show only to admins
  oppMmr: number;
  mmrDelta: number;
  marginPct: number;
  createdAt: Date;
}

export async function playerMatchHistory(userId: string, limit = 10): Promise<HistoryRow[]> {
  const matches = await prisma.rankedMatch.findMany({
    where: { OR: [{ aId: userId }, { bId: userId }] },
    orderBy: { createdAt: 'desc' },
    take: limit,
  });
  return matches.map((m) => {
    const iAmA = m.aId === userId;
    return {
      won: m.winnerId === userId,
      opponentId: iAmA ? m.bId : m.aId,
      myMmr: iAmA ? m.aMmr : m.bMmr,
      oppMmr: iAmA ? m.bMmr : m.aMmr,
      mmrDelta: m.mmrDelta,
      marginPct: m.marginPct,
      createdAt: m.createdAt,
    };
  });
}

/** Public-safe description of how close a match was. */
export function marginWord(marginPct: number): string {
  if (marginPct >= GAME.mmBlowoutMarginPct) return 'stomp';
  if (marginPct >= 0.25) return 'clear win';
  return 'nail-biter';
}

// ---------------------------------------------------------------------------
// The matchmaker ticker (shard 0 only, like the season ticker)
// ---------------------------------------------------------------------------

export function startMatchmaker(client: Client): void {
  const tickSafely = () => void tick(client).catch((err) => console.error('Matchmaker error:', err));
  tickSafely();
  setInterval(tickSafely, GAME.matchmakerTickSec * 1000);
}

let ticking = false;

async function tick(client: Client): Promise<void> {
  if (ticking) return; // a slow tick (many matches) must not overlap the next
  ticking = true;
  try {
    await expireStaleEntries(client);

    const entries = await prisma.rankedQueue.findMany({ orderBy: { joinedAt: 'asc' } });
    if (entries.length < 2) return;

    const cfg = await ensureConfig();
    const lastOpponent = await recentOpponents(entries.map((e) => e.userId));
    const pairs = pairEntries(entries, cfg.baseWindow, new Date(), lastOpponent);

    for (const pair of pairs) {
      await resolvePair(client, pair, cfg).catch((err) => console.error('Ranked match error:', err));
    }
  } finally {
    ticking = false;
  }
}

/** Most recent ranked opponent per queued user — used to avoid instant rematches. */
async function recentOpponents(userIds: string[]): Promise<Map<string, string>> {
  const recent = await prisma.rankedMatch.findMany({
    where: { OR: [{ aId: { in: userIds } }, { bId: { in: userIds } }] },
    orderBy: { createdAt: 'desc' },
    take: 100,
  });
  const map = new Map<string, string>();
  for (const m of recent) {
    if (!map.has(m.aId)) map.set(m.aId, m.bId);
    if (!map.has(m.bId)) map.set(m.bId, m.aId);
  }
  return map;
}

async function expireStaleEntries(client: Client): Promise<void> {
  const cutoff = new Date(Date.now() - GAME.mmQueueTimeoutMin * 60 * 1000);
  const stale = await prisma.rankedQueue.findMany({ where: { joinedAt: { lt: cutoff } } });
  if (stale.length === 0) return;
  await prisma.rankedQueue.deleteMany({ where: { userId: { in: stale.map((e) => e.userId) } } });
  for (const entry of stale) {
    const content = `⌛ <@${entry.userId}> No ranked opponent found in ${GAME.mmQueueTimeoutMin} minutes — you've been removed from the queue. Try again later!`;
    if (entry.channelId) {
      await sendToChannel(client, entry.channelId, { content }).catch(() => undefined);
    } else {
      await sendToUser(client, entry.userId, { content });
    }
  }
}

async function ensureConfig(): Promise<MatchmakingConfig> {
  return prisma.matchmakingConfig.upsert({
    where: { id: 1 },
    update: {},
    create: { id: 1, baseWindow: GAME.mmBaseWindow, kFactor: GAME.rankedKBase },
  });
}

// ---------------------------------------------------------------------------
// Match resolution
// ---------------------------------------------------------------------------

type QueueRow = { userId: string; cardId: number; channelId: string | null; joinedAt: Date };

class ClaimLostError extends Error {}

/** Resolve one pairing end-to-end. Exported so the e2e suite can drive a full
 *  match (with a stub client) without standing up the ticker. */
export async function resolvePair(client: Client, pair: Pairing<QueueRow & QueuedPlayer>, cfg: MatchmakingConfig): Promise<void> {
  const { a, b, windowUsed } = pair;

  const [cardA, cardB] = await Promise.all([
    prisma.card.findUnique({ where: { id: a.cardId }, include: { definition: true, frame: true, dye: true } }),
    prisma.card.findUnique({ where: { id: b.cardId }, include: { definition: true, frame: true, dye: true } }),
  ]);

  // A queued card may have been traded, burned, or injured since joining —
  // that side silently drops out and the other stays queued.
  const invalidA = !cardA || cardA.ownerId !== a.userId || cardA.durability <= 0;
  const invalidB = !cardB || cardB.ownerId !== b.userId || cardB.durability <= 0;
  if (invalidA || invalidB) {
    const gone = invalidA ? a : b;
    await prisma.rankedQueue.deleteMany({ where: { userId: gone.userId } });
    const content = `⚠️ <@${gone.userId}> Your queued card is no longer battle-ready — you've been removed from the ranked queue.`;
    if (gone.channelId) {
      await sendToChannel(client, gone.channelId, { content }).catch(() => undefined);
    } else {
      await sendToUser(client, gone.userId, { content });
    }
    return;
  }

  const statsA = computeStats({ ...cardA, frameSlug: cardA.frame?.frameSlug ?? null, hasDye: Boolean(cardA.dye) });
  const statsB = computeStats({ ...cardB, frameSlug: cardB.frame?.frameSlug ?? null, hasDye: Boolean(cardB.dye) });
  const result = simulate({ card: cardA, stats: statsA }, { card: cardB, stats: statsB });

  const winnerIsA = result.winner === 'a';
  const marginPct = winnerIsA ? result.aHpLeft / statsA.hp : result.bHpLeft / statsB.hp;
  const now = new Date();
  const waitSecA = Math.round((now.getTime() - a.joinedAt.getTime()) / 1000);
  const waitSecB = Math.round((now.getTime() - b.joinedAt.getTime()) / 1000);

  let report: MatchReport;
  try {
    report = await prisma.$transaction(async (tx) => {
      // Claim both queue entries atomically — if another process (or a /ranked
      // leave) got there first, the whole match is void.
      const claimed = await tx.rankedQueue.deleteMany({ where: { userId: { in: [a.userId, b.userId] } } });
      if (claimed.count !== 2) throw new ClaimLostError();

      const [userA, userB] = await Promise.all([
        tx.user.findUniqueOrThrow({ where: { id: a.userId } }),
        tx.user.findUniqueOrThrow({ where: { id: b.userId } }),
      ]);
      const winner = winnerIsA ? userA : userB;
      const loser = winnerIsA ? userB : userA;

      const delta = mmrDelta(winner.mmr, loser.mmr, cfg.kFactor, winner.rankedMatches);
      const winnerNewMmr = winner.mmr + delta;
      const loserNewMmr = Math.max(0, loser.mmr - delta);

      await tx.user.update({
        where: { id: winner.id },
        data: {
          mmr: winnerNewMmr,
          peakMmr: Math.max(winner.peakMmr, winnerNewMmr),
          rankedWins: { increment: 1 },
          rankedMatches: { increment: 1 },
          tickets: { increment: GAME.rankedWinTickets },
        },
      });
      await tx.user.update({
        where: { id: loser.id },
        data: { mmr: loserNewMmr, rankedLosses: { increment: 1 }, rankedMatches: { increment: 1 } },
      });

      // The permanent match log — self-tuning reads it now, it's the training
      // dataset for a future learned matchmaker, and detailJson is the full
      // replay behind the website's /ranked/match/:id page.
      const match = await tx.rankedMatch.create({
        data: {
          aId: a.userId,
          bId: b.userId,
          aMmr: userA.mmr,
          bMmr: userB.mmr,
          winnerId: winner.id,
          mmrDelta: delta,
          marginPct,
          windowUsed,
          waitSecA,
          waitSecB,
          detailJson: JSON.stringify({
            log: result.fullLog,
            a: { code: cardA.code, name: cardA.definition.name, printNumber: cardA.printNumber, level: cardA.level },
            b: { code: cardB.code, name: cardB.definition.name, printNumber: cardB.printNumber, level: cardB.level },
            aHpLeft: result.aHpLeft,
            bHpLeft: result.bHpLeft,
            aHpMax: statsA.hp,
            bHpMax: statsB.hp,
          }),
        },
      });

      return {
        matchId: match.id,
        winnerId: winner.id,
        loserId: loser.id,
        winnerBefore: winner.mmr,
        winnerAfter: winnerNewMmr,
        loserBefore: loser.mmr,
        loserAfter: loserNewMmr,
      };
    });
  } catch (err) {
    if (err instanceof ClaimLostError) return;
    throw err;
  }

  await announceMatch(client, { a, b, cardA, cardB, statsA, statsB, result, report }).catch((err) =>
    console.error('Ranked announce error:', err),
  );
  await maybeTune();
}

interface MatchReport {
  matchId: number;
  winnerId: string;
  loserId: string;
  winnerBefore: number;
  winnerAfter: number;
  loserBefore: number;
  loserAfter: number;
}

async function maybeTune(): Promise<void> {
  const total = await prisma.rankedMatch.count();
  const cfg = await ensureConfig();
  if (total - cfg.matchesAtLastTune < GAME.mmTuneEveryMatches) return;

  // Tune on a few periods of history so one weird batch doesn't whipsaw it.
  const recent = await prisma.rankedMatch.findMany({
    orderBy: { createdAt: 'desc' },
    take: GAME.mmTuneEveryMatches * 3,
  });
  const tuned = computeTune(recent, cfg);
  await prisma.matchmakingConfig.update({
    where: { id: 1 },
    data: { baseWindow: tuned.baseWindow, kFactor: tuned.kFactor, tunedAt: new Date(), matchesAtLastTune: total },
  });
  if (tuned.notes.length > 0) console.log(`[matchmaker] self-tune after ${total} matches: ${tuned.notes.join('; ')}`);
}

// ---------------------------------------------------------------------------
// Announcements — sent over REST so shard 0's ticker can post to channels on
// ANY shard (the gateway cache only knows this shard's guilds). Web joins have
// no channel: those players get a best-effort DM instead (closed DMs are fine
// — the website's match page is the authoritative record either way).
// ---------------------------------------------------------------------------

async function sendToChannel(
  client: Client,
  channelId: string,
  payload: { content?: string; embeds?: object[] },
  image?: Buffer,
): Promise<void> {
  await client.rest.post(Routes.channelMessages(channelId), {
    body: payload,
    files: image ? [{ name: 'ranked.png', data: image }] : undefined,
  });
}

async function sendToUser(
  client: Client,
  userId: string,
  payload: { content?: string; embeds?: object[] },
  image?: Buffer,
): Promise<void> {
  await client.users
    .fetch(userId)
    .then((u) =>
      u.send({
        content: payload.content,
        embeds: payload.embeds as never,
        files: image ? [{ attachment: image, name: 'ranked.png' }] : undefined,
      }),
    )
    .catch(() => undefined);
}

async function announceMatch(
  client: Client,
  ctx: {
    a: QueueRow;
    b: QueueRow;
    cardA: BattleCard;
    cardB: BattleCard;
    statsA: ReturnType<typeof computeStats>;
    statsB: ReturnType<typeof computeStats>;
    result: ReturnType<typeof simulate>;
    report: MatchReport;
  },
): Promise<void> {
  const { a, b, cardA, cardB, result, report } = ctx;

  const tierLine = (userId: string, before: number, after: number): string => {
    const from = rankFor(before);
    const to = rankFor(after);
    if (to.minMmr > from.minMmr) return `📈 <@${userId}> was **promoted to ${to.emoji} ${to.name}**!`;
    if (to.minMmr < from.minMmr) return `📉 <@${userId}> dropped to **${to.emoji} ${to.name}**.`;
    return '';
  };

  const winnerCard = report.winnerId === a.userId ? cardA : cardB;
  const winnerTier = rankFor(report.winnerAfter);
  const rankChanges = [
    tierLine(report.winnerId, report.winnerBefore, report.winnerAfter),
    tierLine(report.loserId, report.loserBefore, report.loserAfter),
  ]
    .filter(Boolean)
    .join('\n');

  const embed = new EmbedBuilder()
    .setTitle('🏟️ Ranked Match')
    .setDescription(result.log.join('\n'))
    .addFields(
      {
        name: `${rankFor(report.winnerId === a.userId ? report.winnerBefore : report.loserBefore).emoji} ${cardA.definition.name} (v${cardA.printNumber})`,
        value: `<@${a.userId}>\n❤️ ${result.aHpLeft}/${ctx.statsA.hp}`,
        inline: true,
      },
      {
        name: `${rankFor(report.winnerId === b.userId ? report.winnerBefore : report.loserBefore).emoji} ${cardB.definition.name} (v${cardB.printNumber})`,
        value: `<@${b.userId}>\n❤️ ${result.bHpLeft}/${ctx.statsB.hp}`,
        inline: true,
      },
      {
        name: 'Result',
        value:
          `🏆 <@${report.winnerId}>'s **${winnerCard.definition.name}** takes the ranked win! ` +
          `${GAME.ticketSymbol} +${GAME.rankedWinTickets}` +
          (rankChanges ? `\n${rankChanges}` : ''),
      },
    )
    .setColor(winnerTier.color)
    .setImage('attachment://ranked.png');

  const image = await renderDropRow([
    {
      ...cardA.definition,
      printNumber: cardA.printNumber,
      condition: cardA.condition,
      level: cardA.level,
      frameSlug: cardA.frame?.frameSlug ?? null,
      dye: cardA.dye,
      morph: cardA.morph,
    },
    {
      ...cardB.definition,
      printNumber: cardB.printNumber,
      condition: cardB.condition,
      level: cardB.level,
      frameSlug: cardB.frame?.frameSlug ?? null,
      dye: cardB.dye,
      morph: cardB.morph,
    },
  ]);

  const matchUrl = `${panelConfig.publicUrl}/ranked/match/${report.matchId}`;
  const content = `⚔️ <@${a.userId}> vs <@${b.userId}>\n📜 Full battle log: ${matchUrl}`;

  // Fan out per participant: Discord joins → the channel they queued from
  // (deduped when both queued in the same one); web joins → best-effort DM.
  const channels = [...new Set([a.channelId, b.channelId].filter((c): c is string => Boolean(c)))];
  for (const channelId of channels) {
    await sendToChannel(client, channelId, { content, embeds: [embed.toJSON()] }, image).catch((err) =>
      console.error(`Ranked announce to ${channelId} failed:`, err),
    );
  }
  for (const side of [a, b]) {
    if (side.channelId) continue;
    await sendToUser(client, side.userId, { content, embeds: [embed.toJSON()] }, image);
  }
}
