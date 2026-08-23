// Release queue: admin-staged batches of NOT-YET-LIVE event cards.
//
// A queued card has no CardDefinition row, so drops/gacha/lookup/seed can never
// see it — that's the whole gating mechanism (randomDefinition filters only by
// rarity, and seed.ts upserts every characters.json entry unconditionally, so
// neither may learn about a card before release). The portrait is downloaded at
// QUEUE time and staged as base64 TEXT on the row (source URLs expire; Bytes
// would break backup.ts's JSON dump/restore round-trip).
//
// Release replays the normal import pipeline per card — commitCharacter()
// (art + characters.json) then registerCharacterInDb() — by handing the staged
// bytes back as a data: URL, so a released card is byte-for-byte identical to a
// live /import. Releases are claimed with a conditional updateMany on `status`
// (seasons.ts pattern) so only one racer executes, and per-card `releasedAt`
// markers make a crashed/re-run release resume instead of duplicating.
//
// Shared by the /release command and the admin panel: every mutation returns
// {ok, message} like cosmeticsActions.ts.
import { Client, Routes } from 'discord.js';
import { ReleaseBatch, ReleaseBatchCard } from '@prisma/client';
import { logAdminAction } from './adminAudit';
import {
  CommitCharacterInput,
  commitCharacter,
  downloadImage,
  normalizeRarities,
} from './characterImport';
import { registerCharacterInDb } from './characterRegistry';
import { GAME } from './constants';
import { prisma } from './db';
import { renderCard, renderDropRow } from './render';

export interface ReleaseReply {
  ok: boolean;
  message: string;
  warning?: string;
}

export type BatchWithCards = ReleaseBatch & { cards: ReleaseBatchCard[] };
export type BatchSummary = ReleaseBatch & { _count: { cards: number } };

/** Statuses a batch can still be edited/queued-to/released in. */
const OPEN = ['pending', 'scheduled'] as const;

const MAX_NAME = 60;

// ---------------------------------------------------------------------------
// Batch CRUD
// ---------------------------------------------------------------------------

export async function createBatch(
  actorId: string,
  name: string,
): Promise<ReleaseReply & { batchId?: string }> {
  const trimmed = name.trim().slice(0, MAX_NAME);
  if (!trimmed) return { ok: false, message: 'Give the batch a name.' };
  const open = await prisma.releaseBatch.count({ where: { status: { in: [...OPEN] } } });
  if (open >= GAME.releaseMaxOpenBatches) {
    return { ok: false, message: `Too many open batches (max ${GAME.releaseMaxOpenBatches}) — release or cancel one first.` };
  }
  const batch = await prisma.releaseBatch.create({
    data: { name: trimmed, createdBy: actorId },
  });
  await logAdminAction(actorId, 'release.create', `batch "${trimmed}"`);
  return { ok: true, message: `📦 Batch **${trimmed}** created.`, batchId: batch.id };
}

export async function renameBatch(
  actorId: string,
  batchId: string,
  fields: { name?: string; note?: string },
): Promise<ReleaseReply> {
  const data: { name?: string; note?: string } = {};
  if (fields.name !== undefined) {
    const trimmed = fields.name.trim().slice(0, MAX_NAME);
    if (!trimmed) return { ok: false, message: 'Batch name cannot be empty.' };
    data.name = trimmed;
  }
  if (fields.note !== undefined) data.note = fields.note.trim().slice(0, 500);
  if (Object.keys(data).length === 0) return { ok: false, message: 'Nothing to change.' };
  const updated = await prisma.releaseBatch.updateMany({
    where: { id: batchId, status: { in: [...OPEN] } },
    data,
  });
  if (updated.count === 0) return { ok: false, message: 'That batch is no longer editable.' };
  return { ok: true, message: '📦 Batch updated.' };
}

/** Schedule (at = future UTC instant) or unschedule (at = null) a batch. */
export async function scheduleBatch(
  actorId: string,
  batchId: string,
  at: Date | null,
): Promise<ReleaseReply> {
  if (at === null) {
    const updated = await prisma.releaseBatch.updateMany({
      where: { id: batchId, status: 'scheduled' },
      data: { status: 'pending', scheduledAt: null },
    });
    if (updated.count === 0) return { ok: false, message: 'That batch is not scheduled.' };
    await logAdminAction(actorId, 'release.unschedule', `batch ${batchId}`);
    return { ok: true, message: '📦 Schedule cleared — batch is back to pending.' };
  }
  const updated = await prisma.releaseBatch.updateMany({
    where: { id: batchId, status: { in: [...OPEN] } },
    data: { status: 'scheduled', scheduledAt: at },
  });
  if (updated.count === 0) return { ok: false, message: 'That batch can no longer be scheduled.' };
  await logAdminAction(actorId, 'release.schedule', `batch ${batchId} → ${formatInstant(at)}`);
  const warning = at <= new Date() ? 'That time is in the past — it will release within a minute.' : undefined;
  return { ok: true, message: `📦 Scheduled for ${formatInstant(at)}.`, warning };
}

export async function setAnnounceChannel(
  actorId: string,
  batchId: string,
  channelId: string | null,
): Promise<ReleaseReply> {
  const updated = await prisma.releaseBatch.updateMany({
    where: { id: batchId, status: { in: [...OPEN] } },
    data: { announceChannelId: channelId },
  });
  if (updated.count === 0) return { ok: false, message: 'That batch is no longer editable.' };
  return {
    ok: true,
    message: channelId ? `📣 Release will be announced in <#${channelId}>.` : '🔕 Announcement cleared — silent release.',
  };
}

export async function cancelBatch(actorId: string, batchId: string): Promise<ReleaseReply> {
  const updated = await prisma.releaseBatch.updateMany({
    where: { id: batchId, status: { in: [...OPEN] } },
    data: { status: 'cancelled', scheduledAt: null },
  });
  if (updated.count === 0) return { ok: false, message: 'That batch cannot be cancelled (already releasing/released?).' };
  await logAdminAction(actorId, 'release.cancel', `batch ${batchId}`);
  return { ok: true, message: '🗑️ Batch cancelled. Its queued cards will never go live.' };
}

export async function listBatches(opts?: { openOnly?: boolean; limit?: number }): Promise<BatchSummary[]> {
  return prisma.releaseBatch.findMany({
    where: opts?.openOnly ? { status: { in: [...OPEN] } } : undefined,
    include: { _count: { select: { cards: true } } },
    orderBy: { createdAt: 'desc' },
    take: opts?.limit ?? 50,
  });
}

export async function getBatch(batchId: string): Promise<BatchWithCards | null> {
  return prisma.releaseBatch.findUnique({
    where: { id: batchId },
    include: { cards: { orderBy: { id: 'asc' } } },
  });
}

// ---------------------------------------------------------------------------
// Queueing cards
// ---------------------------------------------------------------------------

/**
 * Stage one card into an open batch. Takes the exact CommitCharacterInput both
 * import surfaces already build, downloads the portrait NOW (Discord CDN /
 * booru URLs expire long before a scheduled release), and upserts by
 * (batchId, slug) so re-queuing the same character replaces the earlier stage.
 */
export async function queueCardToBatch(
  actorId: string,
  batchId: string,
  input: CommitCharacterInput,
): Promise<ReleaseReply> {
  const batch = await prisma.releaseBatch.findUnique({
    where: { id: batchId },
    include: { _count: { select: { cards: true } } },
  });
  if (!batch || !(OPEN as readonly string[]).includes(batch.status)) {
    return { ok: false, message: 'That batch is no longer accepting cards.' };
  }
  const existing = await prisma.releaseBatchCard.findUnique({
    where: { batchId_slug: { batchId, slug: input.slug } },
  });
  if (!existing && batch._count.cards >= GAME.releaseMaxCardsPerBatch) {
    return { ok: false, message: `Batch is full (max ${GAME.releaseMaxCardsPerBatch} cards).` };
  }

  let buffer: Buffer;
  let ext: string;
  try {
    ({ buffer, ext } = await downloadImage(input.imageUrl));
  } catch (err) {
    return { ok: false, message: `Could not fetch the portrait: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (buffer.length > GAME.releaseMaxImageBytes) {
    return { ok: false, message: `Portrait too large (${(buffer.length / 1024 / 1024).toFixed(1)} MB, max ${GAME.releaseMaxImageBytes / 1024 / 1024} MB).` };
  }

  const warnings: string[] = [];
  const live = await prisma.character.findUnique({ where: { slug: input.slug } });
  if (live) warnings.push(`"${live.name}" is already live under this slug — releasing will UPDATE the existing card (art + name), not add a duplicate.`);
  const elsewhere = await prisma.releaseBatchCard.findFirst({
    where: { slug: input.slug, batchId: { not: batchId }, batch: { status: { in: [...OPEN] } } },
    include: { batch: { select: { name: true } } },
  });
  if (elsewhere) warnings.push(`Also queued in batch "${elsewhere.batch.name}" — whichever releases later wins.`);

  const rarities = normalizeRarities(input.rarities);
  const data = {
    slug: input.slug,
    name: input.name,
    series: input.series,
    sourceUrl: input.sourceUrl ?? null,
    seriesUrl: input.seriesUrl ?? null,
    malId: input.malId ?? null,
    anilistId: input.anilistId ?? null,
    rarities: JSON.stringify(rarities),
    imageB64: buffer.toString('base64'),
    imageExt: ext,
    imageBytes: buffer.length,
    releasedAt: null,
    error: '',
    queuedBy: actorId,
  };
  await prisma.releaseBatchCard.upsert({
    where: { batchId_slug: { batchId, slug: input.slug } },
    update: data,
    create: { ...data, batchId },
  });
  await logAdminAction(actorId, 'release.queue', `${input.name} (${rarities.join('/')}) → batch "${batch.name}"`);
  return {
    ok: true,
    message: `📦 **${input.name}** (${rarities.map((r) => r.toUpperCase()).join(', ')}) ${existing ? 're-queued' : 'queued'} to **${batch.name}**.`,
    warning: warnings.length ? warnings.join(' ') : undefined,
  };
}

export async function removeCardFromBatch(actorId: string, cardId: number): Promise<ReleaseReply> {
  const card = await prisma.releaseBatchCard.findUnique({ where: { id: cardId } });
  if (!card) return { ok: false, message: 'That queued card no longer exists.' };
  // Guard on the batch still being open — a release claims status first, so a
  // removal that loses this race fails instead of silently vanishing mid-release.
  const deleted = await prisma.releaseBatchCard.deleteMany({
    where: { id: cardId, batch: { status: { in: [...OPEN] } } },
  });
  if (deleted.count === 0) return { ok: false, message: 'Too late — that batch is already releasing.' };
  await logAdminAction(actorId, 'release.unqueue', `${card.name} (batch ${card.batchId})`);
  return { ok: true, message: `🗑️ **${card.name}** removed from the batch.` };
}

// ---------------------------------------------------------------------------
// Previews (admin-only surfaces — staged art must never ride a public route)
// ---------------------------------------------------------------------------

export function stagedArt(card: ReleaseBatchCard): { buffer: Buffer; ext: string } | null {
  if (!card.imageB64) return null;
  return { buffer: Buffer.from(card.imageB64, 'base64'), ext: card.imageExt };
}

function stagedSpec(card: ReleaseBatchCard): {
  slug: string; name: string; series: string; rarity: string;
  printNumber: number; condition: string; art?: Buffer;
} {
  const rarities: string[] = JSON.parse(card.rarities);
  return {
    slug: card.slug,
    name: card.name,
    series: card.series,
    rarity: rarities[0] ?? 'r',
    printNumber: 1,
    condition: 'mint',
    art: stagedArt(card)?.buffer,
  };
}

export async function renderStagedCard(card: ReleaseBatchCard): Promise<Buffer> {
  return renderCard(stagedSpec(card));
}

/** Row strip of the first few staged cards (batch views + release announcement). */
export async function renderStagedBatch(cards: ReleaseBatchCard[]): Promise<Buffer> {
  return renderDropRow(cards.slice(0, 5).map(stagedSpec));
}

// ---------------------------------------------------------------------------
// Schedule-time parsing
// ---------------------------------------------------------------------------

export type ScheduleTz = 'pt' | 'utc';

/**
 * Parse "YYYY-MM-DD HH:mm" (space or T) as a wall time in PST/PDT (default) or
 * UTC, to a UTC instant. PT conversion iterates the Intl offset twice so DST
 * boundary inputs converge.
 */
export function parseScheduleInput(raw: string, tz: ScheduleTz = 'pt'): { ok: true; date: Date } | { ok: false; message: string } {
  const m = raw.trim().match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/);
  if (!m) return { ok: false, message: 'Use the format `YYYY-MM-DD HH:mm`, e.g. `2026-09-01 18:00`.' };
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) {
    return { ok: false, message: 'That date/time is out of range.' };
  }
  const wallUtc = Date.UTC(y, mo - 1, d, h, mi);
  if (tz === 'utc') return { ok: true, date: new Date(wallUtc) };
  let ts = wallUtc;
  for (let i = 0; i < 2; i++) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: GAME.releaseScheduleTz,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(ts));
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
    const asTz = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
    ts += wallUtc - asTz;
  }
  return { ok: true, date: new Date(ts) };
}

/** "Sep 1, 2026, 6:00 PM PT" — plain text so bot and web can share messages. */
export function formatInstant(d: Date): string {
  return `${d.toLocaleString('en-US', {
    timeZone: GAME.releaseScheduleTz,
    month: 'short', day: 'numeric', year: 'numeric',
    hour: 'numeric', minute: '2-digit',
  })} PT`;
}

// ---------------------------------------------------------------------------
// Release execution
// ---------------------------------------------------------------------------

export interface ReleaseSummary {
  batchId: string;
  name: string;
  released: { slug: string; name: string; rarities: string[]; isNew: boolean }[];
  skipped: number;
  failed: { slug: string; error: string }[];
}

/**
 * Release-now entry point (command + panel). Claims the batch via conditional
 * updateMany so a racing scheduler/admin loses cleanly. A 'released' batch with
 * failed (unreleased) cards can be claimed again — that's the retry path, and
 * per-card releasedAt markers make it re-run only the failures.
 */
export async function releaseBatchNow(
  actorId: string,
  batchId: string,
): Promise<ReleaseReply & { summary?: ReleaseSummary }> {
  const batch = await getBatch(batchId);
  if (!batch) return { ok: false, message: 'No such batch.' };
  const pending = batch.cards.filter((c) => !c.releasedAt);
  if (batch.status === 'releasing') return { ok: false, message: 'That batch is already releasing.' };
  if (batch.status === 'cancelled') return { ok: false, message: 'That batch was cancelled.' };
  if (pending.length === 0) {
    return { ok: false, message: batch.status === 'released' ? 'That batch has already been released.' : 'Nothing queued in that batch.' };
  }
  const claimed = await prisma.releaseBatch.updateMany({
    where: { id: batchId, status: batch.status },
    data: { status: 'releasing' },
  });
  if (claimed.count === 0) return { ok: false, message: 'Someone else just started releasing that batch.' };

  const summary = await releaseBatch(batchId, actorId);
  const parts = [`🚀 **${summary.name}** released: ${summary.released.length} card(s) live.`];
  if (summary.skipped > 0) parts.push(`${summary.skipped} already released earlier.`);
  if (summary.failed.length > 0) parts.push(`⚠️ ${summary.failed.length} failed — check the batch view and retry.`);
  return { ok: true, message: parts.join(' '), summary };
}

/**
 * Execute a release. Caller must have already claimed status='releasing'.
 * Per-card failures are recorded and skipped, never fatal; every step per card
 * is an upsert, so re-running after a crash is safe.
 */
export async function releaseBatch(batchId: string, actorId: string): Promise<ReleaseSummary> {
  const batch = await prisma.releaseBatch.findUniqueOrThrow({
    where: { id: batchId },
    include: { cards: { where: { releasedAt: null }, orderBy: { id: 'asc' } } },
  });
  const skipped = await prisma.releaseBatchCard.count({
    where: { batchId, releasedAt: { not: null } },
  });

  const summary: ReleaseSummary = { batchId, name: batch.name, released: [], skipped, failed: [] };
  const announceCards: ReleaseBatchCard[] = [];

  for (const card of batch.cards) {
    try {
      if (!card.imageB64) throw new Error('Staged image is missing.');
      const mime = card.imageExt === '.png' ? 'image/png' : card.imageExt === '.webp' ? 'image/webp' : 'image/jpeg';
      const input: CommitCharacterInput = {
        slug: card.slug,
        name: card.name,
        series: card.series,
        sourceUrl: card.sourceUrl,
        seriesUrl: card.seriesUrl,
        malId: card.malId,
        anilistId: card.anilistId,
        rarities: JSON.parse(card.rarities),
        imageUrl: `data:${mime};base64,${card.imageB64}`,
      };
      await commitCharacter(input); // art + characters.json — same path as live /import
      const { variants } = await registerCharacterInDb(input); // the moment the card goes live
      await prisma.releaseBatchCard.update({
        where: { id: card.id },
        data: { releasedAt: new Date(), imageB64: '', error: '' },
      });
      summary.released.push({
        slug: card.slug,
        name: card.name,
        rarities: variants.map((v) => v.rarity),
        isNew: variants.every((v) => v.isNew),
      });
      announceCards.push(card); // bytes still in memory for the announcement strip
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      summary.failed.push({ slug: card.slug, error: msg });
      await prisma.releaseBatchCard.update({ where: { id: card.id }, data: { error: msg } })
        .catch(() => undefined);
    }
  }

  await prisma.releaseBatch.update({
    where: { id: batchId },
    data: { status: 'released', releasedAt: new Date(), releasedBy: actorId, scheduledAt: null },
  });
  await logAdminAction(
    actorId,
    'release.batch',
    `"${batch.name}": ${summary.released.length} released, ${summary.failed.length} failed, ${skipped} skipped`,
  );

  if (batch.announceChannelId && summary.released.length > 0) {
    await announceRelease(batch, summary, announceCards).catch((err) =>
      console.error(`Release announce for batch ${batchId} failed:`, err),
    );
  }
  console.log(`Release batch "${batch.name}": ${summary.released.length} live, ${summary.failed.length} failed.`);
  return summary;
}

// ---------------------------------------------------------------------------
// Announcement (optional per-batch channel)
// ---------------------------------------------------------------------------

// Module-level client handle so the scheduler can announce without threading
// the Client everywhere (matchmaking.ts bindRankedClient pattern). Set once at
// startup on shard 0 — the only shard that runs releases.
let clientRef: Client | undefined;
export function bindReleaseClient(client: Client): void {
  clientRef = client;
}

async function announceRelease(
  batch: ReleaseBatch,
  summary: ReleaseSummary,
  cards: ReleaseBatchCard[],
): Promise<void> {
  if (!clientRef || !batch.announceChannelId) return;
  const lines = summary.released
    .slice(0, 15)
    .map((c) => `• **${c.name}** (${c.rarities.map((r) => r.toUpperCase()).join(', ')})`);
  if (summary.released.length > 15) lines.push(`…and ${summary.released.length - 15} more!`);
  const embed = {
    title: `📦 New cards: ${batch.name}`,
    description: (batch.note ? `${batch.note}\n\n` : '') + lines.join('\n'),
    color: 0xf5a623,
    footer: { text: 'Now dropping and pullable!' },
  };
  const image = await renderStagedBatch(cards).catch(() => undefined);
  await clientRef.rest.post(Routes.channelMessages(batch.announceChannelId), {
    body: {
      embeds: [image ? { ...embed, image: { url: 'attachment://release.png' } } : embed],
    },
    files: image ? [{ name: 'release.png', data: image }] : undefined,
  });
}

// ---------------------------------------------------------------------------
// Scheduled-release ticker (shard 0 only, started from bot.ts)
// ---------------------------------------------------------------------------

/**
 * One scheduler pass — exported so the e2e suite can drive it without waiting
 * on the interval. Picks up due scheduled batches AND stale 'releasing'
 * batches (crash mid-release) whose lease has expired, claims each with a
 * conditional updateMany, and releases.
 */
export async function releaseTick(now: Date = new Date()): Promise<string[]> {
  const due = await prisma.releaseBatch.findMany({
    where: {
      OR: [
        { status: 'scheduled', scheduledAt: { lte: now } },
        { status: 'releasing', updatedAt: { lt: new Date(now.getTime() - GAME.releaseStaleLeaseMs) } },
      ],
    },
    orderBy: { scheduledAt: 'asc' },
    take: 5,
  });
  const released: string[] = [];
  for (const batch of due) {
    const claimed = await prisma.releaseBatch.updateMany({
      where: { id: batch.id, status: batch.status, updatedAt: batch.updatedAt },
      data: { status: 'releasing' },
    });
    if (claimed.count === 0) continue; // another racer won
    await releaseBatch(batch.id, batch.status === 'releasing' ? (batch.releasedBy ?? 'scheduler') : 'scheduler');
    released.push(batch.id);
  }
  return released;
}

export function startReleaseTicker(): void {
  const tickSafely = () => void releaseTick().catch((err) => console.error('Release ticker error:', err));
  tickSafely();
  setInterval(tickSafely, GAME.releaseTickMs);
}
