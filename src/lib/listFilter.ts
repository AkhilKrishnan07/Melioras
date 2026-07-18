// Reusable, stateless filter/sort state for paginated card & dye lists.
//
// A CardFilter/DyeFilter is encoded into a compact string that rides inside
// button/select customIds (`col:<userId>:<page>:<enc>`), so filtered views
// survive restarts and work across shards, exactly like plain pagination.
//
// Encoding format ("pair packing"):
//   - pairs joined by `_`, e.g. `r.sxu_q.rem_l.5_m1_s.ld`
//   - each pair is a single-char key followed by `.value` (string pairs) or
//     a bare `1` (boolean flags — only encoded when true)
//   - rarity is packed one char per rarity: c/r/s/x/u  (x = ssr)
//   - condition is packed one char per tier: d/p/g/e/m
//   - sort+dir pack into 2 chars: sort char (d/r/l/p/n) + dir char (a/d),
//     e.g. `ld` = level desc; omitted entirely for the default (date desc)
//   - the whole encoding NEVER contains `:` (the customId separator) — the
//     free-text query strips `:` `&` `_` `.` and is capped at 20 chars
//   - a default filter encodes to '' and '' (or garbage) decodes back to the
//     default, so old two-part `col:<id>:<page>` customIds keep working
//
// Length guarantee: a maximal CardFilter encodes to under 65 chars, keeping
// the longest customId shape (`col:<19-char-snowflake>:<page>:<enc>`) under
// Discord's 100-char limit (asserted in scripts/e2e-test.ts). encodeFilter
// also accepts an optional byte budget and drops `q` first if it would
// overflow.
import { Prisma } from '@prisma/client';

export interface CardFilter {
  rarity?: string[]; // subset of c/r/sr/ssr/ur
  q?: string; // name OR series contains, ≤20 chars, ':' '&' '_' '.' stripped
  cond?: string[]; // subset of damaged|poor|good|excellent|mint
  minLevel?: number;
  morph?: boolean;
  dyed?: boolean;
  framed?: boolean;
  sandbox?: boolean;
  sort: 'date' | 'rarity' | 'level' | 'print' | 'name';
  dir: 'asc' | 'desc';
}

export const DEFAULT_FILTER: CardFilter = { sort: 'date', dir: 'desc' };

export const RARITY_TO_CHAR: Record<string, string> = { c: 'c', r: 'r', sr: 's', ssr: 'x', ur: 'u' };
export const CHAR_TO_RARITY: Record<string, string> = { c: 'c', r: 'r', s: 'sr', x: 'ssr', u: 'ur' };
export const RARITY_ORDER = ['c', 'r', 'sr', 'ssr', 'ur'];

const COND_TO_CHAR: Record<string, string> = { damaged: 'd', poor: 'p', good: 'g', excellent: 'e', mint: 'm' };
const CHAR_TO_COND: Record<string, string> = { d: 'damaged', p: 'poor', g: 'good', e: 'excellent', m: 'mint' };
const COND_ORDER = ['damaged', 'poor', 'good', 'excellent', 'mint'];

const SORT_TO_CHAR: Record<CardFilter['sort'], string> = { date: 'd', rarity: 'r', level: 'l', print: 'p', name: 'n' };
const CHAR_TO_SORT: Record<string, CardFilter['sort']> = { d: 'date', r: 'rarity', l: 'level', p: 'print', n: 'name' };

const MAX_QUERY_LEN = 20;
const MAX_MIN_LEVEL = 999;

/** Strip characters that would break the encoding or customId routing. */
export function sanitizeQuery(raw: string): string {
  return raw.replace(/[:&_.]/g, '').trim().slice(0, MAX_QUERY_LEN);
}

// ---------------------------------------------------------------------------
// Pair packing internals (shared by CardFilter and DyeFilter)
// ---------------------------------------------------------------------------

export function packPairs(pairs: [key: string, value: string | true][]): string {
  return pairs.map(([k, v]) => (v === true ? `${k}1` : `${k}.${v}`)).join('_');
}

/** Tolerant parse: returns a key→value map; malformed tokens are skipped. */
export function parsePairs(s: string): Map<string, string | true> {
  const out = new Map<string, string | true>();
  for (const token of s.split('_')) {
    if (token.length < 2) continue;
    const key = token[0];
    if (token[1] === '.') out.set(key, token.slice(2));
    else if (token === `${key}1`) out.set(key, true);
  }
  return out;
}

/** Pack a subset of `order` into one char each; undefined when empty/invalid. */
export function packSet(values: string[] | undefined, toChar: Record<string, string>, order: string[]): string | undefined {
  if (!values || values.length === 0) return undefined;
  const chars = order.filter((v) => values.includes(v)).map((v) => toChar[v]);
  return chars.length > 0 ? chars.join('') : undefined;
}

export function unpackSet(packed: string, fromChar: Record<string, string>, order: string[]): string[] | undefined {
  const seen = new Set<string>();
  for (const ch of packed) {
    const v = fromChar[ch];
    if (v) seen.add(v);
  }
  if (seen.size === 0) return undefined;
  return order.filter((v) => seen.has(v));
}

// ---------------------------------------------------------------------------
// CardFilter encode/decode
// ---------------------------------------------------------------------------

/**
 * Encode a filter for embedding in a customId. Default filter → ''.
 * If `budget` is given and the encoding would exceed it, the free-text query
 * is dropped first (everything else is small and bounded).
 */
export function encodeFilter(f: CardFilter, budget?: number): string {
  const build = (includeQ: boolean): string => {
    const pairs: [string, string | true][] = [];
    const rarity = packSet(f.rarity, RARITY_TO_CHAR, RARITY_ORDER);
    if (rarity) pairs.push(['r', rarity]);
    const q = f.q ? sanitizeQuery(f.q) : '';
    if (includeQ && q) pairs.push(['q', q]);
    const cond = packSet(f.cond, COND_TO_CHAR, COND_ORDER);
    if (cond) pairs.push(['c', cond]);
    if (f.minLevel && f.minLevel > 1) pairs.push(['l', String(Math.min(Math.floor(f.minLevel), MAX_MIN_LEVEL))]);
    if (f.morph) pairs.push(['m', true]);
    if (f.dyed) pairs.push(['y', true]);
    if (f.framed) pairs.push(['f', true]);
    if (f.sandbox) pairs.push(['b', true]);
    if (f.sort !== DEFAULT_FILTER.sort || f.dir !== DEFAULT_FILTER.dir) {
      pairs.push(['s', `${SORT_TO_CHAR[f.sort] ?? 'd'}${f.dir === 'asc' ? 'a' : 'd'}`]);
    }
    return packPairs(pairs);
  };
  const full = build(true);
  if (budget !== undefined && full.length > budget) return build(false);
  return full;
}

/** Tolerant decode: '' / undefined / garbage all yield DEFAULT_FILTER. */
export function decodeFilter(s: string | undefined): CardFilter {
  const f: CardFilter = { ...DEFAULT_FILTER };
  if (!s) return f;
  const pairs = parsePairs(s);
  for (const [key, value] of pairs) {
    if (key === 'r' && typeof value === 'string') f.rarity = unpackSet(value, CHAR_TO_RARITY, RARITY_ORDER);
    else if (key === 'q' && typeof value === 'string') {
      const q = sanitizeQuery(value);
      if (q) f.q = q;
    } else if (key === 'c' && typeof value === 'string') f.cond = unpackSet(value, CHAR_TO_COND, COND_ORDER);
    else if (key === 'l' && typeof value === 'string') {
      const n = Number.parseInt(value, 10);
      if (Number.isFinite(n) && n > 1) f.minLevel = Math.min(n, MAX_MIN_LEVEL);
    } else if (key === 'm' && value === true) f.morph = true;
    else if (key === 'y' && value === true) f.dyed = true;
    else if (key === 'f' && value === true) f.framed = true;
    else if (key === 'b' && value === true) f.sandbox = true;
    else if (key === 's' && typeof value === 'string' && value.length === 2) {
      const sort = CHAR_TO_SORT[value[0]];
      const dir = value[1] === 'a' ? 'asc' : value[1] === 'd' ? 'desc' : undefined;
      if (sort && dir) {
        f.sort = sort;
        f.dir = dir;
      }
    }
  }
  return f;
}

// ---------------------------------------------------------------------------
// Prisma query builders
// ---------------------------------------------------------------------------

export function cardWhere(ownerId: string, f: CardFilter): Prisma.CardWhereInput {
  const where: Prisma.CardWhereInput = { ownerId };
  if (f.rarity && f.rarity.length > 0) where.definition = { rarity: { in: f.rarity } };
  if (f.q) {
    // Prisma's `mode: 'insensitive'` is Postgres-only and THROWS on SQLite,
    // so it's spread in conditionally. (SQLite LIKE is already
    // case-insensitive for ASCII, so dev behavior still matches.)
    const insensitive = process.env.DATABASE_URL?.startsWith('postgres') ? ({ mode: 'insensitive' } as const) : {};
    where.AND = [
      {
        OR: [
          { definition: { name: { contains: f.q, ...insensitive } } },
          { definition: { series: { contains: f.q, ...insensitive } } },
        ],
      },
    ];
  }
  if (f.cond && f.cond.length > 0) where.condition = { in: f.cond };
  if (f.minLevel && f.minLevel > 1) where.level = { gte: f.minLevel };
  if (f.morph) where.morph = { not: null };
  if (f.dyed) where.dye = { isNot: null };
  if (f.framed) where.frame = { isNot: null };
  if (f.sandbox) where.sandboxed = true;
  return where;
}

export function cardOrderBy(f: CardFilter): Prisma.CardOrderByWithRelationInput[] {
  const dir = f.dir;
  // Sorting by the rarity STRING works only because the rarity codes happen
  // to sort alphabetically in ladder order: c < r < sr < ssr < ur. An e2e
  // guard asserts this holds for the RARITIES keys in src/lib/rarity.ts —
  // if a new rarity code ever breaks alphabetical order, this needs a
  // numeric rank column (or a mapped sort) instead.
  const primary: Prisma.CardOrderByWithRelationInput =
    f.sort === 'rarity'
      ? { definition: { rarity: dir } }
      : f.sort === 'name'
        ? { definition: { name: dir } }
        : f.sort === 'print'
          ? { printNumber: dir }
          : f.sort === 'level'
            ? { level: dir }
            : { createdAt: dir };
  // Stable tiebreak so pagination never shows/skips rows twice when the
  // primary key has duplicates (same level, same name, ...).
  return [primary, { id: dir }];
}

// ---------------------------------------------------------------------------
// Web query-string parsing (?rarity=sr,ur&q=rem&sort=level&dir=desc&morph=1)
// ---------------------------------------------------------------------------

function queryList(v: unknown): string[] {
  if (typeof v !== 'string') return [];
  return v
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function queryFlag(v: unknown): boolean {
  return v === '1' || v === 'true' || v === 'on';
}

export function parseFilterQuery(q: Record<string, unknown>): CardFilter {
  const f: CardFilter = { ...DEFAULT_FILTER };
  const rarity = queryList(q.rarity).filter((r) => RARITY_ORDER.includes(r));
  if (rarity.length > 0) f.rarity = RARITY_ORDER.filter((r) => rarity.includes(r));
  if (typeof q.q === 'string') {
    const text = sanitizeQuery(q.q);
    if (text) f.q = text;
  }
  const cond = queryList(q.cond).filter((c) => COND_ORDER.includes(c));
  if (cond.length > 0) f.cond = COND_ORDER.filter((c) => cond.includes(c));
  if (typeof q.minLevel === 'string') {
    const n = Number.parseInt(q.minLevel, 10);
    if (Number.isFinite(n) && n > 1) f.minLevel = Math.min(n, MAX_MIN_LEVEL);
  }
  if (queryFlag(q.morph)) f.morph = true;
  if (queryFlag(q.dyed)) f.dyed = true;
  if (queryFlag(q.framed)) f.framed = true;
  if (queryFlag(q.sandbox)) f.sandbox = true;
  if (typeof q.sort === 'string' && (Object.keys(SORT_TO_CHAR) as string[]).includes(q.sort)) {
    f.sort = q.sort as CardFilter['sort'];
  }
  if (q.dir === 'asc' || q.dir === 'desc') f.dir = q.dir;
  return f;
}

// ---------------------------------------------------------------------------
// Human-readable summary (embed footers)
// ---------------------------------------------------------------------------

const SORT_LABEL: Record<CardFilter['sort'], string> = {
  date: 'Date',
  rarity: 'Rarity',
  level: 'Level',
  print: 'Print',
  name: 'Name',
};

/** Short summary like "SR/UR · “rem” · Lv5+ · Morphed · Rarity ↓"; '' when default. */
export function describeFilter(f: CardFilter): string {
  const parts: string[] = [];
  if (f.rarity && f.rarity.length > 0) parts.push(f.rarity.map((r) => r.toUpperCase()).join('/'));
  if (f.q) parts.push(`“${f.q}”`);
  if (f.cond && f.cond.length > 0) parts.push(f.cond.map((c) => c[0].toUpperCase() + c.slice(1)).join('/'));
  if (f.minLevel && f.minLevel > 1) parts.push(`Lv${f.minLevel}+`);
  if (f.morph) parts.push('Morphed');
  if (f.dyed) parts.push('Dyed');
  if (f.framed) parts.push('Framed');
  if (f.sandbox) parts.push('Sandboxed');
  if (f.sort !== DEFAULT_FILTER.sort || f.dir !== DEFAULT_FILTER.dir) {
    parts.push(`${SORT_LABEL[f.sort]} ${f.dir === 'asc' ? '↑' : '↓'}`);
  }
  return parts.join(' · ');
}

// ---------------------------------------------------------------------------
// DyeFilter — same pair-packing, smaller surface (dye inventory browsing)
// ---------------------------------------------------------------------------

export interface DyeFilter {
  patterns?: string[]; // subset of solid|gradient|stripes|speckle|glow|dual|mystic
  mystic?: boolean; // true = mystic dyes only
  sort: 'date' | 'name';
  dir: 'asc' | 'desc';
}

export const DEFAULT_DYE_FILTER: DyeFilter = { sort: 'date', dir: 'desc' };

const PATTERN_TO_CHAR: Record<string, string> = {
  solid: 's',
  gradient: 'g',
  stripes: 't',
  speckle: 'k',
  glow: 'l',
  dual: 'd',
  mystic: 'm',
};
const CHAR_TO_PATTERN: Record<string, string> = Object.fromEntries(
  Object.entries(PATTERN_TO_CHAR).map(([k, v]) => [v, k]),
);
const PATTERN_ORDER = Object.keys(PATTERN_TO_CHAR);

const DYE_SORT_TO_CHAR: Record<DyeFilter['sort'], string> = { date: 'd', name: 'n' };
const CHAR_TO_DYE_SORT: Record<string, DyeFilter['sort']> = { d: 'date', n: 'name' };

export function encodeDyeFilter(f: DyeFilter): string {
  const pairs: [string, string | true][] = [];
  const patterns = packSet(f.patterns, PATTERN_TO_CHAR, PATTERN_ORDER);
  if (patterns) pairs.push(['p', patterns]);
  if (f.mystic) pairs.push(['y', true]);
  if (f.sort !== DEFAULT_DYE_FILTER.sort || f.dir !== DEFAULT_DYE_FILTER.dir) {
    pairs.push(['s', `${DYE_SORT_TO_CHAR[f.sort] ?? 'd'}${f.dir === 'asc' ? 'a' : 'd'}`]);
  }
  return packPairs(pairs);
}

export function decodeDyeFilter(s: string | undefined): DyeFilter {
  const f: DyeFilter = { ...DEFAULT_DYE_FILTER };
  if (!s) return f;
  const pairs = parsePairs(s);
  for (const [key, value] of pairs) {
    if (key === 'p' && typeof value === 'string') f.patterns = unpackSet(value, CHAR_TO_PATTERN, PATTERN_ORDER);
    else if (key === 'y' && value === true) f.mystic = true;
    else if (key === 's' && typeof value === 'string' && value.length === 2) {
      const sort = CHAR_TO_DYE_SORT[value[0]];
      const dir = value[1] === 'a' ? 'asc' : value[1] === 'd' ? 'desc' : undefined;
      if (sort && dir) {
        f.sort = sort;
        f.dir = dir;
      }
    }
  }
  return f;
}

/** All of a user's dyes (applied + free) matching the filter. */
export function dyeWhere(ownerId: string, f: DyeFilter): Prisma.DyeWhereInput {
  const where: Prisma.DyeWhereInput = { ownerId };
  if (f.patterns && f.patterns.length > 0) where.pattern = { in: f.patterns };
  if (f.mystic) where.mystic = true;
  return where;
}

export function dyeOrderBy(f: DyeFilter): Prisma.DyeOrderByWithRelationInput[] {
  const primary: Prisma.DyeOrderByWithRelationInput = f.sort === 'name' ? { name: f.dir } : { createdAt: f.dir };
  return [primary, { id: f.dir }];
}

/** Short summary for the dye inventory footer; '' when default. */
export function describeDyeFilter(f: DyeFilter): string {
  const parts: string[] = [];
  if (f.patterns && f.patterns.length > 0) parts.push(f.patterns.join('/'));
  if (f.mystic) parts.push('Mystic only');
  if (f.sort !== DEFAULT_DYE_FILTER.sort || f.dir !== DEFAULT_DYE_FILTER.dir) {
    parts.push(`${f.sort === 'name' ? 'Name' : 'Date'} ${f.dir === 'asc' ? '↑' : '↓'}`);
  }
  return parts.join(' · ');
}
