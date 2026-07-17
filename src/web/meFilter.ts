// Collection filter adapter for the website's /me page.
//
// This deliberately EXTENDS src/lib/listFilter.ts rather than re-exporting it:
// the web form offers tri-state toggles (only / exclude / any) for
// morph/dyed/framed/sandbox, which the compact customId encoding used by the
// Discord views has no room for (it only encodes the positive case). The
// Prisma where/orderBy building is delegated to listFilter so the actual
// query semantics (including the Postgres-only case-insensitive `contains`)
// stay single-sourced; only the exclusion clauses are layered on here.
import { Prisma } from '@prisma/client';
import {
  CardFilter as BaseCardFilter,
  cardOrderBy as baseCardOrderBy,
  cardWhere as baseCardWhere,
} from '../lib/listFilter';

export interface CardFilter {
  rarity: string[]; // e.g. ['sr', 'ur'] — empty = all
  q: string; // substring match on character name or series
  cond: string[]; // e.g. ['mint', 'excellent'] — empty = all
  minLevel: number | null;
  morph?: boolean; // true = only morphs, false = exclude morphs, undefined = both
  dyed?: boolean;
  framed?: boolean;
  sandbox?: boolean;
  sort: 'date' | 'rarity' | 'level' | 'print' | 'name';
  dir: 'asc' | 'desc';
}

const RARITY_KEYS = ['c', 'r', 'sr', 'ssr', 'ur'];
const COND_KEYS = ['damaged', 'poor', 'good', 'excellent', 'mint'];
const SORT_KEYS: CardFilter['sort'][] = ['date', 'rarity', 'level', 'print', 'name'];

function parseList(raw: unknown, allowed: string[]): string[] {
  return String(raw ?? '')
    .toLowerCase()
    .split(',')
    .map((s) => s.trim())
    .filter((s) => allowed.includes(s));
}

/** '1'/'true' → true, '0'/'false' → false, anything else → undefined. */
function parseBool(raw: unknown): boolean | undefined {
  const s = String(raw ?? '').toLowerCase();
  if (s === '1' || s === 'true') return true;
  if (s === '0' || s === 'false') return false;
  return undefined;
}

/** Parse web query params (?rarity=sr,ur&q=rem&cond=mint&minLevel=3&morph=1&sort=level&dir=desc). */
export function parseFilterQuery(query: Record<string, unknown>): CardFilter {
  const minLevel = Number.parseInt(String(query.minLevel ?? ''), 10);
  const sort = String(query.sort ?? 'date').toLowerCase() as CardFilter['sort'];
  const dir = String(query.dir ?? '').toLowerCase();
  return {
    rarity: parseList(query.rarity, RARITY_KEYS),
    q: String(query.q ?? '').trim(),
    cond: parseList(query.cond, COND_KEYS),
    minLevel: Number.isFinite(minLevel) && minLevel > 1 ? minLevel : null,
    morph: parseBool(query.morph),
    dyed: parseBool(query.dyed),
    framed: parseBool(query.framed),
    sandbox: parseBool(query.sandbox),
    sort: SORT_KEYS.includes(sort) ? sort : 'date',
    dir: dir === 'asc' ? 'asc' : 'desc',
  };
}

/** The positive-only projection listFilter understands; exclusions are layered on after. */
function toBase(f: CardFilter): BaseCardFilter {
  return {
    rarity: f.rarity.length > 0 ? f.rarity : undefined,
    q: f.q || undefined,
    cond: f.cond.length > 0 ? f.cond : undefined,
    minLevel: f.minLevel ?? undefined,
    morph: f.morph === true || undefined,
    dyed: f.dyed === true || undefined,
    framed: f.framed === true || undefined,
    sandbox: f.sandbox === true || undefined,
    sort: f.sort,
    dir: f.dir,
  };
}

/** Prisma where clause for a user's cards under this filter. */
export function cardWhere(ownerId: string, f: CardFilter): Prisma.CardWhereInput {
  const where = baseCardWhere(ownerId, toBase(f));
  // Tri-state "exclude" cases the shared encoding can't express
  if (f.morph === false) where.morph = null;
  if (f.dyed === false) where.dye = { is: null };
  if (f.framed === false) where.frame = { is: null };
  if (f.sandbox === false) where.sandboxed = false;
  return where;
}

/** Prisma orderBy for the filter's sort/dir (stable tiebreak keeps pages consistent). */
export function cardOrderBy(f: CardFilter): Prisma.CardOrderByWithRelationInput[] {
  return baseCardOrderBy(toBase(f));
}

/** Short human-readable summary of the active filter ('' when unfiltered). */
export function describeFilter(f: CardFilter): string {
  const parts: string[] = [];
  if (f.rarity.length > 0) parts.push(f.rarity.map((r) => r.toUpperCase()).join('/'));
  if (f.q) parts.push(`“${f.q}”`);
  if (f.cond.length > 0) parts.push(f.cond.join('/'));
  if (f.minLevel !== null) parts.push(`Lv ${f.minLevel}+`);
  if (f.morph !== undefined) parts.push(f.morph ? 'morphs' : 'no morphs');
  if (f.dyed !== undefined) parts.push(f.dyed ? 'dyed' : 'undyed');
  if (f.framed !== undefined) parts.push(f.framed ? 'framed' : 'unframed');
  if (f.sandbox !== undefined) parts.push(f.sandbox ? 'sandbox' : 'real');
  if (f.sort !== 'date' || f.dir !== 'desc') parts.push(`sorted by ${f.sort} ${f.dir}`);
  return parts.join(' · ');
}
