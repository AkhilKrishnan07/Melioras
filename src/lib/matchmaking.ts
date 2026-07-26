// Ranked matchmaking — ASYNC "ghost" matches.
//
// A player queues one card with /ranked join (or the website) and the match
// resolves INSTANTLY against a snapshot of a similar-MMR player who has also
// queued THIS SEASON (RankedParticipant). No waiting for a live opponent: you
// play the moment you want, matched against anyone in the season's pool near
// your rank. The opponent is a frozen "ghost" — only the ACTIVE player's rating
// moves. That's fair (you fight a similar rating) and, because tiers are
// percentile-learned (lib/rank.ts), absolute MMR drift from one-sided updates
// doesn't distort the visible ladder.
//
// Ranked battles do NOT wear durability (injured cards can't queue, but a match
// never injures one) — the stakes are rating, not repair bills.
//
// Fairness vs match quality is still SELF-TUNING: computeTune nudges the search
// window (narrower when too many stomps) and the K-factor (from how calibrated
// ratings are) off recent match history. Every match is logged (RankedMatch)
// for that tuner and for the website's replay page.
import { Client, EmbedBuilder, Routes } from 'discord.js';
import { MatchmakingConfig, RankedParticipant } from '@prisma/client';
import { BattleCard, simulate } from './battle';
import { normalizeCode } from './codes';
import { panelConfig } from '../config';
import { GAME } from './constants';
import { ensureUser, prisma } from './db';
import { isCardListed } from './market';
import { expectedScore, isProvisional, rankFor, recomputeRankThresholds } from './rank';
import { currentRankedSeason } from './rankedSeason';
import { renderDropRow } from './render';
import { isSandbox } from './sandbox';
import { computeStats } from './stats';

// ---------------------------------------------------------------------------
// Self-tuning (pure — exported so e2e can drive it directly)
// ---------------------------------------------------------------------------

export interface TuneMatch {
  aId: string;
  aMmr: number;
  bMmr: number;
  winnerId: string;
  marginPct: number;
  waitSecA: number; // always 0 now (instant matches) — kept for the log schema
  waitSecB: number;
}

export interface TuneResult {
  baseWindow: number;
  kFactor: number;
  notes: string[];
}

const TUNE_WINDOW_MIN = 60;
const TUNE_WINDOW_MAX = 600;
const TUNE_K_MIN = 16;
const TUNE_K_MAX = 48;

/**
 * Nudge the matchmaking parameters off recent match quality:
 *  - baseWindow: narrow when too many matches are one-sided stomps (pair closer
 *    ratings), widen when matches are consistently tight (we can afford a looser
 *    net without hurting fairness).
 *  - kFactor: "surprise" is the mean probability Elo gave the player who LOST.
 *    ≈0.5 means ratings predict nothing → raise K so they adapt; low surprise
 *    means ratings are calibrated → lower K for stability.
 */
export function computeTune(recent: TuneMatch[], current: { baseWindow: number; kFactor: number }): TuneResult {
  const notes: string[] = [];
  let { baseWindow, kFactor } = current;
  if (recent.length === 0) return { baseWindow, kFactor, notes };

  const blowoutRate = recent.filter((m) => m.marginPct >= GAME.mmBlowoutMarginPct).length / recent.length;
  const surprise =
    recent.reduce((s, m) => {
      const winnerMmr = m.winnerId === m.aId ? m.aMmr : m.bMmr;
      const loserMmr = m.winnerId === m.aId ? m.bMmr : m.aMmr;
      return s + (1 - expectedScore(winnerMmr, loserMmr));
    }, 0) / recent.length;

  if (blowoutRate > 0.35) {
    baseWindow = Math.max(TUNE_WINDOW_MIN, Math.round(baseWindow * 0.85));
    notes.push(`${Math.round(blowoutRate * 100)}% blowouts → narrow window to ${baseWindow}`);
  } else if (blowoutRate < 0.15) {
    baseWindow = Math.min(TUNE_WINDOW_MAX, Math.round(baseWindow * 1.1));
    notes.push(`${Math.round(blowoutRate * 100)}% blowouts (tight matches) → widen window to ${baseWindow}`);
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

async function ensureConfig(): Promise<MatchmakingConfig> {
  return prisma.matchmakingConfig.upsert({
    where: { id: 1 },
    update: {},
    create: { id: 1, baseWindow: GAME.mmBaseWindow, kFactor: GAME.rankedKBase },
  });
}

// ---------------------------------------------------------------------------
// Queue → instant match
// ---------------------------------------------------------------------------

export interface QueueReply {
  ok: boolean;
  message: string;
  matchId?: number;
}

/** Where the match came from — Discord joins announce to their channel; web
 *  joins have none, so the result is DMed and shown on the website. */
export type QueueOrigin =
  | { kind: 'discord'; guildId: string; channelId: string }
  | { kind: 'web' };

/** Find a similar-MMR ghost from the season pool whose card is still resolvable. */
async function findGhost(
  seasonId: number,
  userId: string,
  myMmr: number,
): Promise<{ participant: RankedParticipant; card: BattleCard; windowUsed: number } | null> {
  const tryWindow = async (window: number) => {
    const cands = await prisma.rankedParticipant.findMany({
      where: { seasonId, userId: { not: userId }, mmr: { gte: myMmr - window, lte: myMmr + window } },
      take: 100,
    });
    cands.sort((a, b) => Math.abs(a.mmr - myMmr) - Math.abs(b.mmr - myMmr));
    for (const c of cands) {
      const card = await prisma.card.findUnique({ where: { id: c.cardId }, include: { definition: true, frame: true, dye: true } });
      if (card) return { participant: c, card, windowUsed: window };
    }
    return null;
  };

  const cfg = await ensureConfig();
  for (const window of [cfg.baseWindow, cfg.baseWindow * 3, GAME.rankedMatchMaxWindow]) {
    const hit = await tryWindow(window);
    if (hit) return hit;
  }

  // Nothing inside the widest window — take the globally nearest valid ghost.
  const [below, above] = await Promise.all([
    prisma.rankedParticipant.findMany({ where: { seasonId, userId: { not: userId }, mmr: { lte: myMmr } }, orderBy: { mmr: 'desc' }, take: 5 }),
    prisma.rankedParticipant.findMany({ where: { seasonId, userId: { not: userId }, mmr: { gt: myMmr } }, orderBy: { mmr: 'asc' }, take: 5 }),
  ]);
  const nearest = [...below, ...above].sort((a, b) => Math.abs(a.mmr - myMmr) - Math.abs(b.mmr - myMmr));
  for (const c of nearest) {
    const card = await prisma.card.findUnique({ where: { id: c.cardId }, include: { definition: true, frame: true, dye: true } });
    if (card) return { participant: c, card, windowUsed: Math.abs(c.mmr - myMmr) };
  }
  return null;
}

export async function playRankedMatch(userId: string, rawCode: string, origin: QueueOrigin): Promise<QueueReply> {
  const code = normalizeCode(rawCode);
  const user = await ensureUser(userId);

  if (await isSandbox(userId)) return { ok: false, message: '🧪 Ranked is disabled inside the sandbox — /sandbox exit first.' };

  const card = await prisma.card.findUnique({ where: { code }, include: { definition: true, frame: true, dye: true } });
  if (!card || card.ownerId !== userId) return { ok: false, message: `You don't own a card with code \`${code}\`. Check /collection.` };
  if (card.sandboxed) return { ok: false, message: "🧪 Sandbox cards can't enter ranked — queue with a real card." };
  if (card.durability <= 0) return { ok: false, message: `**${card.definition.name}** is injured (0% durability) — /repair it first.` };
  if (await isCardListed(card.id)) return { ok: false, message: `**${card.definition.name}** is listed on the market — /market cancel it before queueing.` };

  const season = await currentRankedSeason();
  if (!season) return { ok: false, message: 'No ranked season is open right now — try again in a moment.' };

  // Enroll into (or refresh) this season's pool — this is what makes you a
  // future ghost opponent for everyone else who queues.
  await prisma.rankedParticipant.upsert({
    where: { seasonId_userId: { seasonId: season.id, userId } },
    update: { cardId: card.id, mmr: user.mmr, updatedAt: new Date() },
    create: { seasonId: season.id, userId, cardId: card.id, mmr: user.mmr },
  });

  const ghost = await findGhost(season.id, userId, user.mmr);
  const tier = rankFor(user.mmr);
  if (!ghost) {
    return {
      ok: true,
      message:
        `⚔️ **${card.definition.name}** \`${card.code}\` is entered in this season's ranked pool ` +
        `(${tier.emoji} ${tier.name}${isProvisional(user.rankedMatches) ? ' · calibrating' : ''}). ` +
        `No eligible opponents have queued yet — you'll be matched the instant someone near your rank does. Try again soon!`,
    };
  }

  return resolveGhostMatch(userId, card, user.mmr, user.rankedMatches, user.peakMmr, ghost, origin, season.id);
}

/** Resolve one instant match, update ONLY the active player, log + announce. */
async function resolveGhostMatch(
  userId: string,
  myCard: BattleCard,
  myMmr: number,
  myMatches: number,
  myPeak: number,
  ghost: { participant: RankedParticipant; card: BattleCard; windowUsed: number },
  origin: QueueOrigin,
  seasonId: number,
): Promise<QueueReply> {
  const oppId = ghost.participant.userId;
  const oppMmr = ghost.participant.mmr;
  const oppCard = ghost.card;

  const statsA = computeStats({ ...myCard, frameSlug: myCard.frame?.frameSlug ?? null, hasDye: Boolean(myCard.dye) });
  const statsB = computeStats({ ...oppCard, frameSlug: oppCard.frame?.frameSlug ?? null, hasDye: Boolean(oppCard.dye) });
  const result = simulate({ card: myCard, stats: statsA }, { card: oppCard, stats: statsB });

  const iWon = result.winner === 'a';
  const marginPct = iWon ? result.aHpLeft / statsA.hp : result.bHpLeft / statsB.hp;

  const cfg = await ensureConfig();
  const k = isProvisional(myMatches) ? GAME.rankedKProvisional : cfg.kFactor;
  const signed = Math.round(k * ((iWon ? 1 : 0) - expectedScore(myMmr, oppMmr)));
  const myNewMmr = Math.max(0, myMmr + signed);

  const match = await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: userId },
      data: {
        mmr: myNewMmr,
        peakMmr: Math.max(myPeak, myNewMmr),
        rankedMatches: { increment: 1 },
        ...(iWon ? { rankedWins: { increment: 1 }, tickets: { increment: GAME.rankedWinTickets } } : { rankedLosses: { increment: 1 } }),
      },
    });
    // Keep the pool snapshot current with the player's new rating.
    await tx.rankedParticipant.updateMany({ where: { seasonId, userId }, data: { mmr: myNewMmr } });

    return tx.rankedMatch.create({
      data: {
        aId: userId,
        bId: oppId,
        aMmr: myMmr,
        bMmr: oppMmr,
        winnerId: iWon ? userId : oppId,
        mmrDelta: Math.abs(signed),
        marginPct,
        windowUsed: ghost.windowUsed,
        waitSecA: 0,
        waitSecB: 0,
        detailJson: JSON.stringify({
          log: result.fullLog,
          a: { code: myCard.code, name: myCard.definition.name, printNumber: myCard.printNumber, level: myCard.level },
          b: { code: oppCard.code, name: oppCard.definition.name, printNumber: oppCard.printNumber, level: oppCard.level },
          aHpLeft: result.aHpLeft,
          bHpLeft: result.bHpLeft,
          aHpMax: statsA.hp,
          bHpMax: statsB.hp,
        }),
      },
    });
  });

  await announceMatch(clientRef, {
    userId,
    oppId,
    myCard,
    oppCard,
    statsA,
    statsB,
    result,
    iWon,
    myBefore: myMmr,
    myAfter: myNewMmr,
    matchId: match.id,
    channelId: origin.kind === 'discord' ? origin.channelId : null,
  }).catch((err) => console.error('Ranked announce error:', err));

  await maybeTune();

  const fromTier = rankFor(myMmr);
  const toTier = rankFor(myNewMmr);
  const tierMove =
    toTier.minMmr > fromTier.minMmr ? ` 📈 **Promoted to ${toTier.emoji} ${toTier.name}!**` : toTier.minMmr < fromTier.minMmr ? ` 📉 Dropped to ${toTier.emoji} ${toTier.name}.` : '';

  return {
    ok: true,
    matchId: match.id,
    message:
      `${iWon ? '🏆 **Ranked win!**' : '💀 Ranked loss.'} Your **${myCard.definition.name}** ` +
      `${iWon ? 'beat' : 'fell to'} a season rival's **${oppCard.definition.name}** — ` +
      `you're now ${toTier.emoji} **${toTier.name}**${isProvisional(myMatches + 1) ? ' · calibrating' : ''}.` +
      tierMove,
  };
}

// A module-level client handle so resolveGhostMatch can announce without every
// caller threading the Client through. Set once at startup.
let clientRef: Client;
export function bindRankedClient(client: Client): void {
  clientRef = client;
}

// ---------------------------------------------------------------------------
// Status / overview
// ---------------------------------------------------------------------------

export async function rankedStatus(userId: string): Promise<QueueReply> {
  const user = await ensureUser(userId);
  const tier = rankFor(user.mmr);
  const season = await currentRankedSeason();
  const enrolled = season ? await prisma.rankedParticipant.findUnique({ where: { seasonId_userId: { seasonId: season.id, userId } } }) : null;
  return {
    ok: true,
    message:
      `${tier.emoji} **${tier.name}**${isProvisional(user.rankedMatches) ? ' · calibrating' : ''} — ` +
      `${user.rankedWins}W ${user.rankedLosses}L this season. ` +
      (enrolled ? 'You are in the ranked pool — /ranked join to play a match any time.' : 'Queue with /ranked join to enter this season\'s ranked pool.'),
  };
}

/** Pool size for the season — powers the website panel and admin view. */
export async function poolOverview(): Promise<{ size: number }> {
  const season = await currentRankedSeason();
  return { size: season ? await prisma.rankedParticipant.count({ where: { seasonId: season.id } }) : 0 };
}

// ---------------------------------------------------------------------------
// Match history views (unchanged)
// ---------------------------------------------------------------------------

export interface HistoryRow {
  won: boolean;
  opponentId: string;
  myMmr: number;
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

export function marginWord(marginPct: number): string {
  if (marginPct >= GAME.mmBlowoutMarginPct) return 'stomp';
  if (marginPct >= 0.25) return 'clear win';
  return 'nail-biter';
}

// ---------------------------------------------------------------------------
// Self-tune step (called after each match)
// ---------------------------------------------------------------------------

async function maybeTune(): Promise<void> {
  const total = await prisma.rankedMatch.count();
  const cfg = await ensureConfig();
  if (total - cfg.matchesAtLastTune < GAME.mmTuneEveryMatches) return;

  const recent = await prisma.rankedMatch.findMany({ orderBy: { createdAt: 'desc' }, take: GAME.mmTuneEveryMatches * 3 });
  const tuned = computeTune(recent, cfg);
  await prisma.matchmakingConfig.update({
    where: { id: 1 },
    data: { baseWindow: tuned.baseWindow, kFactor: tuned.kFactor, tunedAt: new Date(), matchesAtLastTune: total },
  });
  // Match quality shifting is also a good moment to re-learn the tier cutoffs.
  await recomputeRankThresholds().catch((err) => console.error('Threshold recompute error:', err));
  if (tuned.notes.length > 0) console.log(`[matchmaker] self-tune after ${total} matches: ${tuned.notes.join('; ')}`);
}

// ---------------------------------------------------------------------------
// Announcement — single recipient (the active player); the ghost gets nothing.
// ---------------------------------------------------------------------------

async function sendToChannel(client: Client, channelId: string, payload: { content?: string; embeds?: object[] }, image?: Buffer): Promise<void> {
  await client.rest.post(Routes.channelMessages(channelId), {
    body: payload,
    files: image ? [{ name: 'ranked.png', data: image }] : undefined,
  });
}

async function sendToUser(client: Client, userId: string, payload: { content?: string; embeds?: object[] }, image?: Buffer): Promise<void> {
  await client.users
    .fetch(userId)
    .then((u) => u.send({ content: payload.content, embeds: payload.embeds as never, files: image ? [{ attachment: image, name: 'ranked.png' }] : undefined }))
    .catch(() => undefined);
}

async function announceMatch(
  client: Client,
  ctx: {
    userId: string;
    oppId: string;
    myCard: BattleCard;
    oppCard: BattleCard;
    statsA: ReturnType<typeof computeStats>;
    statsB: ReturnType<typeof computeStats>;
    result: ReturnType<typeof simulate>;
    iWon: boolean;
    myBefore: number;
    myAfter: number;
    matchId: number;
    channelId: string | null;
  },
): Promise<void> {
  if (!client) return;
  const { userId, oppId, myCard, oppCard, result, iWon, myBefore, myAfter, matchId, channelId } = ctx;

  const fromTier = rankFor(myBefore);
  const toTier = rankFor(myAfter);
  const move =
    toTier.minMmr > fromTier.minMmr
      ? `📈 <@${userId}> was **promoted to ${toTier.emoji} ${toTier.name}**!`
      : toTier.minMmr < fromTier.minMmr
        ? `📉 <@${userId}> dropped to **${toTier.emoji} ${toTier.name}**.`
        : '';

  const embed = new EmbedBuilder()
    .setTitle('🏟️ Ranked Match')
    .setDescription(result.log.join('\n'))
    .addFields(
      { name: `${myCard.definition.name} (v${myCard.printNumber})`, value: `<@${userId}>\n❤️ ${result.aHpLeft}/${ctx.statsA.hp}`, inline: true },
      { name: `${oppCard.definition.name} (v${oppCard.printNumber})`, value: `👤 @${oppId}'s season snapshot\n❤️ ${result.bHpLeft}/${ctx.statsB.hp}`, inline: true },
      {
        name: 'Result',
        value:
          (iWon ? `🏆 <@${userId}> takes the ranked win! ${GAME.ticketSymbol} +${GAME.rankedWinTickets}` : `💀 <@${userId}> lost this one.`) +
          (move ? `\n${move}` : ''),
      },
    )
    .setColor(toTier.color)
    .setImage('attachment://ranked.png');

  const image = await renderDropRow([
    { ...myCard.definition, printNumber: myCard.printNumber, condition: myCard.condition, level: myCard.level, frameSlug: myCard.frame?.frameSlug ?? null, dye: myCard.dye, morph: myCard.morph },
    { ...oppCard.definition, printNumber: oppCard.printNumber, condition: oppCard.condition, level: oppCard.level, frameSlug: oppCard.frame?.frameSlug ?? null, dye: oppCard.dye, morph: oppCard.morph },
  ]);

  const content = `⚔️ <@${userId}> vs a season rival\n📜 Full battle log: ${panelConfig.publicUrl}/ranked/match/${matchId}`;
  if (channelId) {
    await sendToChannel(client, channelId, { content, embeds: [embed.toJSON()] }, image).catch((err) => console.error(`Ranked announce to ${channelId} failed:`, err));
  } else {
    await sendToUser(client, userId, { content, embeds: [embed.toJSON()] }, image);
  }
}
