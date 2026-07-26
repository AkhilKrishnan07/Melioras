// Character importer: given a character name + series, look the character up on
// AniList (free GraphQL API, no key — covers anime / manga / manhwa / manhua),
// grab its details + portrait, and wire it into the existing card pipeline:
//   1. download the portrait to assets/cards/<slug>.<ext> — render.ts's
//      findArtFile() then uses it automatically for that character's cards;
//   2. upsert a { slug, name, series, rarity } row into data/characters.json,
//      the same shape prisma/seed.ts loads into CardDefinition.
// Nothing here touches the DB — run `npm run db:seed` afterwards (or pass the
// CLI's --seed flag) to mint the definition so real cards can drop for it.
import * as fs from 'fs';
import * as path from 'path';
import { RARITIES, Rarity } from './rarity';

const ANILIST_ENDPOINT = 'https://graphql.anilist.co';

export interface CharacterSeed {
  slug: string;
  name: string;
  series: string;
  rarity: string;
}

export interface ImportResult {
  seed: CharacterSeed;
  imagePath: string; // absolute path the portrait was written to
  description: string; // AniList bio (plain text), for display only
  nativeName: string | null;
  matchedSeries: string; // the media title AniList actually matched
  anilistId: number;
  isNewCharacter: boolean; // false when we updated an existing characters.json row
}

export interface ImportOptions {
  character: string;
  series: string;
  rarity?: string; // defaults to 'r'
  slug?: string; // override the auto-generated slug
}

/** Kebab-case slug from a display name: lowercase, alphanumerics, hyphen-joined. */
export function slugify(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

interface AniListCharacter {
  id: number;
  name: { full: string | null; native: string | null };
  image: { large: string | null; medium: string | null };
  description: string | null;
  media: { nodes: { title: { romaji: string | null; english: string | null; native: string | null } }[] };
}

const SEARCH_QUERY = `
query ($search: String) {
  Page(perPage: 15) {
    characters(search: $search, sort: SEARCH_MATCH) {
      id
      name { full native }
      image { large medium }
      description
      media(perPage: 25, sort: POPULARITY_DESC) {
        nodes { title { romaji english native } }
      }
    }
  }
}`;

/** Strip AniList's HTML/markdown bio down to a short plain-text blurb. */
function cleanDescription(raw: string | null): string {
  if (!raw) return '';
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/~!.*?!~/gs, '') // AniList spoiler markers
    .replace(/[*_]{1,3}/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function mediaTitles(c: AniListCharacter): string[] {
  return c.media.nodes.flatMap((n) => [n.title.romaji, n.title.english, n.title.native].filter(Boolean) as string[]);
}

/** Pick the AniList character whose media list best matches the wanted series. */
function pickMatch(chars: AniListCharacter[], series: string): { char: AniListCharacter; matched: string } | null {
  const want = series.trim().toLowerCase();
  // Prefer an exact-ish series match so "Levi / Attack on Titan" doesn't grab a
  // same-named character from another show.
  for (const c of chars) {
    for (const t of mediaTitles(c)) {
      const tl = t.toLowerCase();
      if (tl === want || tl.includes(want) || want.includes(tl)) return { char: c, matched: t };
    }
  }
  // No series overlap: fall back to the top search hit (AniList already ranked
  // by match quality), keeping its own top media title as the series label.
  const top = chars.find((c) => c.image.large || c.image.medium);
  if (top) return { char: top, matched: mediaTitles(top)[0] ?? series };
  return null;
}

async function anilistSearch(term: string): Promise<AniListCharacter[]> {
  const res = await fetch(ANILIST_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query: SEARCH_QUERY, variables: { search: term } }),
  });
  if (!res.ok) throw new Error(`AniList request failed: ${res.status} ${res.statusText}`);
  const json = (await res.json()) as { data?: { Page?: { characters?: AniListCharacter[] } }; errors?: { message: string }[] };
  if (json.errors?.length) throw new Error(`AniList error: ${json.errors.map((e) => e.message).join('; ')}`);
  return json.data?.Page?.characters ?? [];
}

/**
 * AniList's character search is word-order sensitive ("Levi Ackerman" finds
 * nothing, "Levi" finds him), so try progressively looser variants until one
 * returns hits: exact, reversed word order, then each individual word.
 */
async function searchWithFallbacks(name: string): Promise<AniListCharacter[]> {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const variants = [name, words.slice().reverse().join(' '), ...words];
  const seen = new Set<string>();
  for (const v of variants) {
    const key = v.toLowerCase();
    if (!v || seen.has(key)) continue;
    seen.add(key);
    const hits = await anilistSearch(v);
    if (hits.length) return hits;
  }
  return [];
}

/** Download a URL to assets/cards/<slug>.<ext>, removing any stale variants. */
async function downloadPortrait(url: string, slug: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Image download failed: ${res.status} ${res.statusText}`);
  const buf = Buffer.from(await res.arrayBuffer());

  const dir = path.join(process.cwd(), 'assets', 'cards');
  fs.mkdirSync(dir, { recursive: true });
  // render.ts's findArtFile checks these in order — clear all so the new file
  // is the only art for this slug.
  for (const ext of ['.png', '.jpg', '.jpeg', '.webp']) {
    const stale = path.join(dir, slug + ext);
    if (fs.existsSync(stale)) fs.rmSync(stale);
  }
  const urlExt = (url.match(/\.(png|jpe?g|webp)(?:\?|$)/i)?.[1] ?? 'jpg').toLowerCase();
  const ext = urlExt === 'jpeg' ? '.jpg' : `.${urlExt}`;
  const dest = path.join(dir, slug + ext);
  fs.writeFileSync(dest, buf);
  return dest;
}

/** Insert or update a row in data/characters.json (dedupe by slug). */
export function upsertCharacterSeed(seed: CharacterSeed): boolean {
  const file = path.join(process.cwd(), 'data', 'characters.json');
  const list: CharacterSeed[] = JSON.parse(fs.readFileSync(file, 'utf-8'));
  const idx = list.findIndex((c) => c.slug === seed.slug);
  const isNew = idx === -1;
  if (isNew) list.push(seed);
  else list[idx] = seed;
  fs.writeFileSync(file, JSON.stringify(list, null, 2) + '\n');
  return isNew;
}

/**
 * Full import: look up the character, download art, and register the seed.
 * Throws with a clear message when nothing usable is found.
 */
export async function importCharacter(opts: ImportOptions): Promise<ImportResult> {
  const rarity = (opts.rarity ?? 'r').toLowerCase();
  if (!(rarity in RARITIES)) {
    throw new Error(`Invalid rarity "${rarity}". Use one of: ${Object.keys(RARITIES).join(', ')}`);
  }

  const candidates = await searchWithFallbacks(opts.character);
  if (candidates.length === 0) throw new Error(`No character named "${opts.character}" found on AniList.`);

  const match = pickMatch(candidates, opts.series);
  if (!match) throw new Error(`Found "${opts.character}" but no usable portrait image.`);

  const { char, matched } = match;
  const imageUrl = char.image.large || char.image.medium;
  if (!imageUrl) throw new Error(`"${opts.character}" has no portrait on AniList.`);

  const name = char.name.full ?? opts.character;
  const slug = opts.slug ? slugify(opts.slug) : slugify(name);
  if (!slug) throw new Error('Could not derive a slug — pass one explicitly.');

  const imagePath = await downloadPortrait(imageUrl, slug);
  const seed: CharacterSeed = { slug, name, series: opts.series || matched, rarity: rarity as Rarity };
  const isNewCharacter = upsertCharacterSeed(seed);

  return {
    seed,
    imagePath,
    description: cleanDescription(char.description),
    nativeName: char.name.native ?? null,
    matchedSeries: matched,
    anilistId: char.id,
    isNewCharacter,
  };
}
