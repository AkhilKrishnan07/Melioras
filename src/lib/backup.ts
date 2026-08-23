// Automated, tiered database backups — a failsafe against accidental data loss.
//
// A full JSON snapshot of EVERY table (users, cards, inventory, collection,
// trades, clans, ranked, …) is taken on a rolling schedule and written to a
// persistent volume (BACKUP_DIR) and, when configured, mirrored OFF-SITE to an
// S3-compatible bucket. Tiers keep history at multiple horizons:
//   daily (24h) · weekly · monthly · half-yearly · yearly
// so an old-enough snapshot always survives to restore from. Retention prunes
// each tier to its `keep` count.
//
// The snapshot is DB-agnostic (built from Prisma's DMMF, so it auto-covers any
// table added later) — the same file restores into SQLite (dev) or PostgreSQL
// (prod) via scripts/restore-backup.ts.
import { Prisma } from '@prisma/client';
import { gzipSync, gunzipSync } from 'zlib';
import * as fs from 'fs';
import * as path from 'path';
import { backupConfig } from '../config';
import { prisma } from './db';
import { s3Delete, s3Enabled, s3List, s3Put } from './s3';

const BACKUP_VERSION = 1;

export interface Tier {
  name: string;
  intervalMs: number;
  keep: number;
}

const DAY = 24 * 60 * 60 * 1000;
export const TIERS: Tier[] = [
  { name: 'daily', intervalMs: DAY, keep: 7 },
  { name: 'weekly', intervalMs: 7 * DAY, keep: 5 },
  { name: 'monthly', intervalMs: 30 * DAY, keep: 12 },
  { name: 'half-yearly', intervalMs: 182 * DAY, keep: 2 },
  { name: 'yearly', intervalMs: 365 * DAY, keep: 5 },
];

// Parent-before-child insert order (reverse for wipes) so FK constraints hold
// during restore. Any model not listed is appended (safe for leaf tables).
const RESTORE_ORDER = [
  'User', 'Character', 'CardDefinition', 'Clan', 'WarSeason', 'RankedSeason', 'GuildConfig', 'BotSetting',
  'BannedUser', 'RankThresholds', 'MatchmakingConfig', 'RankedQueue', 'RankedParticipant', 'RankedMatch', 'AdminAuditLog',
  'Card', 'CardEvent', 'Dye', 'UserFrame', 'UserBanner', 'Wishlist', 'ClanMember', 'WarResult', 'RankedSeasonResult',
  'MarketListing', 'BattleChallenge', 'Drop', 'DropItem', 'TradeSession', 'TradeItem', 'ImportDraft',
  'ReleaseBatch', 'ReleaseBatchCard',
];

interface BackupFile {
  meta: { version: number; createdAt: string; models: string[] };
  tables: Record<string, unknown[]>;
}

const camel = (name: string): string => name.charAt(0).toLowerCase() + name.slice(1);
const models = () => Prisma.dmmf.datamodel.models;

/** Map DateTime field names per model, so restore can revive ISO strings → Date. */
function dateFields(modelName: string): string[] {
  const m = models().find((x) => x.name === modelName);
  return m ? m.fields.filter((f) => f.type === 'DateTime').map((f) => f.name) : [];
}

/** Dump every table to a plain object (scalars + FK columns only). */
export async function dumpDatabase(): Promise<BackupFile> {
  const tables: Record<string, unknown[]> = {};
  const names: string[] = [];
  for (const m of models()) {
    const client = (prisma as unknown as Record<string, { findMany?: () => Promise<unknown[]> }>)[camel(m.name)];
    if (client?.findMany) {
      tables[m.name] = await client.findMany();
      names.push(m.name);
    }
  }
  return { meta: { version: BACKUP_VERSION, createdAt: new Date().toISOString(), models: names }, tables };
}

/** A gzipped JSON snapshot of the whole database. */
export async function createBackupBuffer(): Promise<Buffer> {
  const dump = await dumpDatabase();
  return gzipSync(Buffer.from(JSON.stringify(dump), 'utf8'));
}

// --- BotSetting-backed per-tier timestamps (survive restarts) ------------------

async function getSetting(key: string): Promise<string | null> {
  const row = await prisma.botSetting.findUnique({ where: { key } });
  return row?.value ?? null;
}
async function setSetting(key: string, value: string): Promise<void> {
  await prisma.botSetting.upsert({ where: { key }, update: { value }, create: { key, value } });
}

// --- Volume + S3 writes --------------------------------------------------------

function tierDir(tier: string): string {
  const dir = path.join(backupConfig.dir, tier);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function timestampName(): string {
  return new Date().toISOString().replace(/[:.]/g, '-') + '.json.gz';
}

/** Keep only the newest `keep` files in a tier (names sort lexically by time). */
function pruneVolume(tier: string, keep: number): void {
  const dir = tierDir(tier);
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json.gz')).sort();
  for (const stale of files.slice(0, Math.max(0, files.length - keep))) {
    try {
      fs.rmSync(path.join(dir, stale));
    } catch {
      /* best effort */
    }
  }
}

async function pruneS3(tier: string, keep: number): Promise<void> {
  const keys = (await s3List(`${tier}/`)).filter((k) => k.endsWith('.json.gz')).sort();
  for (const stale of keys.slice(0, Math.max(0, keys.length - keep))) {
    await s3Delete(stale).catch((e) => console.error('[backup] S3 prune failed:', e instanceof Error ? e.message : e));
  }
}

/** Write one snapshot buffer into a tier (volume always; S3 when configured). */
async function writeToTier(tier: Tier, filename: string, buffer: Buffer): Promise<void> {
  fs.writeFileSync(path.join(tierDir(tier.name), filename), buffer);
  pruneVolume(tier.name, tier.keep);
  if (s3Enabled()) {
    try {
      await s3Put(`${tier.name}/${filename}`, buffer, 'application/gzip');
      await pruneS3(tier.name, tier.keep);
    } catch (e) {
      // Off-site mirror is best-effort — a volume backup still succeeded.
      console.error('[backup] S3 mirror failed:', e instanceof Error ? e.message : e);
    }
  }
}

/**
 * Run any tiers that are due. Builds ONE snapshot and files it into every due
 * tier. Returns the list of tiers written. Safe to call hourly.
 */
export async function runScheduledBackup(now = Date.now()): Promise<string[]> {
  if (!backupConfig.enabled) return [];
  const due: Tier[] = [];
  for (const tier of TIERS) {
    const last = Number(await getSetting(`backup:last:${tier.name}`)) || 0;
    if (now - last >= tier.intervalMs) due.push(tier);
  }
  if (due.length === 0) return [];

  const buffer = await createBackupBuffer();
  const filename = timestampName();
  for (const tier of due) {
    await writeToTier(tier, filename, buffer);
    await setSetting(`backup:last:${tier.name}`, String(now));
  }
  console.log(`[backup] wrote ${(buffer.length / 1024).toFixed(0)}KB snapshot to tiers: ${due.map((t) => t.name).join(', ')}`);
  return due.map((t) => t.name);
}

/** Force an immediate snapshot into the daily tier (admin "Run now" button). */
export async function backupNow(): Promise<{ filename: string; bytes: number; s3: boolean }> {
  const buffer = await createBackupBuffer();
  const filename = timestampName();
  const daily = TIERS[0];
  await writeToTier(daily, filename, buffer);
  await setSetting(`backup:last:${daily.name}`, String(Date.now()));
  return { filename, bytes: buffer.length, s3: s3Enabled() };
}

export interface BackupEntry {
  tier: string;
  filename: string;
  bytes: number;
  mtime: Date;
}

/** List on-volume backups across all tiers, newest first. */
export function listBackups(): BackupEntry[] {
  const out: BackupEntry[] = [];
  for (const tier of TIERS) {
    const dir = path.join(backupConfig.dir, tier.name);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.json.gz')) continue;
      const st = fs.statSync(path.join(dir, f));
      out.push({ tier: tier.name, filename: f, bytes: st.size, mtime: st.mtime });
    }
  }
  return out.sort((a, b) => b.mtime.getTime() - a.mtime.getTime());
}

/** Absolute path to a backup file, guarded against path traversal. */
export function backupFilePath(tier: string, filename: string): string | null {
  if (!TIERS.some((t) => t.name === tier)) return null;
  if (!/^[\w.\-]+\.json\.gz$/.test(filename)) return null;
  const p = path.join(backupConfig.dir, tier, filename);
  if (!p.startsWith(path.join(backupConfig.dir, tier))) return null;
  return fs.existsSync(p) ? p : null;
}

// --- Restore -------------------------------------------------------------------

function parseBackup(buffer: Buffer): BackupFile {
  const raw = buffer[0] === 0x1f && buffer[1] === 0x8b ? gunzipSync(buffer) : buffer; // gz magic
  const data = JSON.parse(raw.toString('utf8')) as BackupFile;
  if (!data.tables || typeof data.tables !== 'object') throw new Error('Not a valid backup file (no tables).');
  return data;
}

/** Revive ISO date strings back into Date objects for a model's DateTime cols. */
function reviveDates(modelName: string, rows: Record<string, unknown>[]): Record<string, unknown>[] {
  const cols = dateFields(modelName);
  if (cols.length === 0) return rows;
  return rows.map((row) => {
    const copy = { ...row };
    for (const c of cols) if (typeof copy[c] === 'string') copy[c] = new Date(copy[c] as string);
    return copy;
  });
}

/**
 * Restore a snapshot into the database. DESTRUCTIVE: wipes every restored table
 * first (child→parent) then re-inserts (parent→child). Runs as one transaction
 * so a failure leaves the DB untouched. Used by scripts/restore-backup.ts.
 */
export async function restoreFromBuffer(buffer: Buffer): Promise<{ tables: number; rows: number }> {
  const data = parseBackup(buffer);
  const present = Object.keys(data.tables);
  const order = [...RESTORE_ORDER.filter((m) => present.includes(m)), ...present.filter((m) => !RESTORE_ORDER.includes(m))];

  let rows = 0;
  await prisma.$transaction(
    async (tx) => {
      // Wipe child→parent.
      for (const modelName of [...order].reverse()) {
        const client = (tx as unknown as Record<string, { deleteMany?: (a: object) => Promise<unknown> }>)[camel(modelName)];
        if (client?.deleteMany) await client.deleteMany({});
      }
      // Insert parent→child.
      for (const modelName of order) {
        const data2 = reviveDates(modelName, (data.tables[modelName] as Record<string, unknown>[]) ?? []);
        if (data2.length === 0) continue;
        const client = (tx as unknown as Record<string, { createMany?: (a: object) => Promise<{ count: number }> }>)[camel(modelName)];
        if (client?.createMany) {
          const res = await client.createMany({ data: data2 });
          rows += res.count;
        }
      }
    },
    { timeout: 120_000 },
  );
  return { tables: order.length, rows };
}

// --- Scheduler -----------------------------------------------------------------

let timer: NodeJS.Timeout | null = null;

/** Start the hourly backup checker (call once, on shard 0). */
export function startBackupScheduler(): void {
  if (!backupConfig.enabled) {
    console.log('[backup] disabled (BACKUP_ENABLED=false).');
    return;
  }
  console.log(`[backup] enabled — dir ${backupConfig.dir}${s3Enabled() ? ' + S3 off-site' : ' (no S3 configured)'}.`);
  const tick = () => void runScheduledBackup().catch((e) => console.error('[backup] run failed:', e instanceof Error ? e.message : e));
  tick(); // catch up on boot
  timer = setInterval(tick, 60 * 60 * 1000);
  timer.unref?.();
}
