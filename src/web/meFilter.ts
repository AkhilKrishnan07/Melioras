// Collection filter adapter for the website's /me page.
//
// INTEGRATION: replace internals with src/lib/listFilter.ts — that module
// (owned by another track) exports the same four functions with the same
// signatures. At merge time this file should collapse to:
//   export { parseFilterQuery, cardWhere, cardOrderBy, describeFilter } from '../lib/listFilter';
//   export type { CardFilter } from '../lib/listFilter';
// Until then it carries a minimal standalone implementation so the web page
// works in isolation.
import { Prisma } from '@prisma/client';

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

/** Prisma where clause for a user's cards under this filter. */
export function cardWhere(ownerId: string, f: CardFilter): Prisma.CardWhereInput {
  const where: Prisma.CardWhereInput = { ownerId };
  const definition: Prisma.CardDefinitionWhereInput = {};
  if (f.rarity.length > 0) definition.rarity = { in: f.rarity };
  if (f.q) {
    definition.OR = [{ name: { contains: f.q } }, { series: { contains: f.q } }];
  }
  if (Object.keys(definition).length > 0) where.definition = definition;
  if (f.cond.length > 0) where.condition = { in: f.cond };
  if (f.minLevel !== null) where.level = { gte: f.minLevel };
  if (f.morph !== undefined) where.morph = f.morph ? { not: null } : null;
  if (f.dyed !== undefined) where.dye = f.dyed ? { isNot: null } : null;
  if (f.framed !== undefined) where.frame = f.framed ? { isNot: null } : null;
  if (f.sandbox !== undefined) where.sandboxed = f.sandbox;
  return where;
}

/** Prisma orderBy for the filter's sort/dir (code tiebreaker keeps pages stable). */
export function cardOrderBy(f: CardFilter): Prisma.CardOrderByWithRelationInput[] {
  const dir = f.dir;
  // Rarity keys happen to sort alphabetically in tier order (c < r < sr < ssr < ur).
  const primary: Prisma.CardOrderByWithRelationInput =
    f.sort === 'rarity'
      ? { definition: { rarity: dir } }
      : f.sort === 'name'
        ? { definition: { name: dir } }
        : f.sort === 'level'
          ? { level: dir }
          : f.sort === 'print'
            ? { printNumber: dir }
            : { createdAt: dir };
  return [primary, { code: 'asc' }];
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
