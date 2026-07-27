// Character importer: given a character name + series, look the character up on
// AniList (free GraphQL API, no key — covers anime / manga / manhwa / manhua)
// and wire it into the existing card pipeline. Two stages so callers can show a
// confirm/pick-a-portrait step before anything is written:
//   1. fetchCharacterPreview() — resolve the character + gather a GALLERY of
//      candidate portraits (AniList's one image, enriched best-effort with
//      MyAnimeList's picture gallery via Jikan). No disk/DB writes.
//   2. commitCharacter() — download the CHOSEN portrait to
//      assets/cards/<slug>.<ext> (render.ts's findArtFile then uses it) and
//      upsert a { slug, name, series, rarity } row into data/characters.json.
// Nothing here touches the DB — callers upsert CardDefinition themselves (the
// slash command, admin site) or run `npm run db:seed` (the CLI's --seed flag).
import * as fs from 'fs';
import * as path from 'path';
import { RARITIES, Rarity } from './rarity';

const ANILIST_ENDPOINT = 'https://graphql.anilist.co';
const JIKAN_ENDPOINT = 'https://api.jikan.moe/v4';
const MAX_GALLERY = 10;

export interface CharacterSeed {
  slug: string;
  name: string;
  series: string;
  rarity: string;
}

/** Result of the read-only preview stage — nothing has been written yet. */
export interface CharacterPreview {
  seed: CharacterSeed; // slug/name/series/rarity as they WOULD be committed
  images: string[]; // candidate portrait URLs (gallery), best first, up to 10
  description: string; // AniList bio (plain text), for display only
  nativeName: string | null;
  matchedSeries: string; // the media title AniList actually matched
  anilistId: number;
  galleryNote: string; // where the extra portraits came from + how identity was verified
}

export interface ImportResult {
  seed: CharacterSeed;
  imagePath: string; // absolute path the portrait was written to
  description: string;
  nativeName: string | null;
  matchedSeries: string;
  anilistId: number;
  isNewCharacter: boolean; // false when we updated an existing characters.json row
}

export interface ImportOptions {
  character: string;
  series: string;
  rarity?: string; // defaults to 'r'
  slug?: string; // override the auto-generated slug
}

/**
 * One fuzzy search hit the admin can pick from. Search is deliberately lenient
 * (typos, wrong series, partial names all still surface options) because a human
 * reviews and confirms before anything is committed.
 */
export interface CharacterCandidate {
  source: 'anilist' | 'mal';
  name: string;
  nativeName: string | null;
  series: string; // representative series for this character
  image: string; // primary portrait URL
  description: string;
  seriesMatch: boolean; // true when `series` matched the requested series (used for ranking)
}

/** fetch() with an abort timeout so a slow/flaky upstream (Jikan) can't hang. */
async function fetchTimeout(url: string, ms: number, init?: RequestInit): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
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
 * Lenient AniList search. AniList does substring (not fuzzy) matching and is
 * word-order sensitive, so we cast a wide net and AGGREGATE hits across many
 * query variants (deduped by id) rather than stopping at the first: the exact
 * phrase, reversed word order, each word, and trailing-trimmed words to absorb
 * typos ("Levii" → "Levi", "Ackermann" → "Ackerman"). A human picks the right
 * one from the results, so over-returning is fine.
 */
async function searchWithFallbacks(name: string): Promise<AniListCharacter[]> {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const variants = [name, words.slice().reverse().join(' '), ...words];
  for (const w of words) {
    if (w.length >= 5) variants.push(w.slice(0, -1)); // drop 1 trailing char
    if (w.length >= 7) variants.push(w.slice(0, -2)); // drop 2
  }
  const seenTerm = new Set<string>();
  const byId = new Map<number, AniListCharacter>();
  for (const v of variants) {
    const key = v.toLowerCase();
    if (v.length < 2 || seenTerm.has(key)) continue;
    seenTerm.add(key);
    try {
      for (const h of await anilistSearch(v)) if (!byId.has(h.id)) byId.set(h.id, h);
    } catch {
      /* skip a variant that errors; others still contribute */
    }
    if (byId.size >= 15) break; // plenty of options for the admin to pick from
  }
  return [...byId.values()];
}

/** Fetch an image URL into a Buffer plus a normalized file extension. */
export async function downloadImage(url: string): Promise<{ buffer: Buffer; ext: string }> {
  const res = await fetchTimeout(url, 15000);
  if (!res.ok) throw new Error(`Image download failed: ${res.status} ${res.statusText}`);
  const buffer = Buffer.from(await res.arrayBuffer());
  const ctype = res.headers.get('content-type') ?? '';
  const fromType = ctype.includes('png') ? 'png' : ctype.includes('webp') ? 'webp' : ctype.includes('jpeg') ? 'jpg' : '';
  const fromUrl = (url.match(/\.(png|jpe?g|webp)(?:\?|$)/i)?.[1] ?? '').toLowerCase().replace('jpeg', 'jpg');
  const ext = `.${fromType || fromUrl || 'jpg'}`;
  return { buffer, ext };
}

/** Write portrait bytes to assets/cards/<slug>.<ext>, clearing stale variants. */
function savePortrait(slug: string, buffer: Buffer, ext: string): string {
  const dir = path.join(process.cwd(), 'assets', 'cards');
  fs.mkdirSync(dir, { recursive: true });
  // render.ts's findArtFile checks these in order — clear all so the new file
  // is the only art for this slug.
  for (const e of ['.png', '.jpg', '.jpeg', '.webp']) {
    const stale = path.join(dir, slug + e);
    if (fs.existsSync(stale)) fs.rmSync(stale);
  }
  const dest = path.join(dir, slug + ext);
  fs.writeFileSync(dest, buffer);
  return dest;
}

interface JikanCharacter {
  mal_id: number;
  name: string;
  favorites: number;
  images?: { jpg?: { image_url?: string } };
  anime?: { anime?: { title?: string } }[];
  manga?: { manga?: { title?: string } }[];
}

/**
 * Best-effort extra portraits from MyAnimeList (via Jikan). MAL/Jikan is often
 * flaky (504s), so this NEVER throws — on any failure it returns [], and the
 * caller falls back to AniList's single image.
 */
async function jikanGallery(name: string, series: string): Promise<string[]> {
  try {
    const searchRes = await fetchTimeout(`${JIKAN_ENDPOINT}/characters?q=${encodeURIComponent(name)}&limit=8`, 5000);
    if (!searchRes.ok) return [];
    const chars = ((await searchRes.json()) as { data?: JikanCharacter[] }).data ?? [];
    if (chars.length === 0) return [];

    const want = series.trim().toLowerCase();
    const titles = (c: JikanCharacter): string[] => [
      ...(c.anime ?? []).map((a) => a.anime?.title ?? ''),
      ...(c.manga ?? []).map((m) => m.manga?.title ?? ''),
    ];
    // Prefer a character whose appearances include the wanted series; else the
    // most-favorited match (Jikan already ranks roughly by relevance).
    const match =
      chars.find((c) => titles(c).some((t) => t && (t.toLowerCase().includes(want) || want.includes(t.toLowerCase())))) ?? chars[0];

    await new Promise((r) => setTimeout(r, 400)); // stay under Jikan's rate limit
    const picsRes = await fetchTimeout(`${JIKAN_ENDPOINT}/characters/${match.mal_id}/pictures`, 5000);
    const urls: string[] = [];
    if (match.images?.jpg?.image_url) urls.push(match.images.jpg.image_url);
    if (picsRes.ok) {
      const pics = ((await picsRes.json()) as { data?: { jpg?: { image_url?: string } }[] }).data ?? [];
      for (const p of pics) if (p.jpg?.image_url) urls.push(p.jpg.image_url);
    }
    return urls;
  } catch {
    return []; // timeout, abort, MAL down — degrade silently
  }
}

// ---------------------------------------------------------------------------
// Danbooru fallback. Booru images are human-tagged per character, so the tag
// IS the identity guarantee — no ML/face-matching needed. We further verify by
// resolving the SERIES to its Danbooru copyright tag and requiring it to
// co-occur with the character tag, which rules out a same-named character from
// another franchise. rating:general keeps results SFW.
// ---------------------------------------------------------------------------

const DANBOORU = 'https://danbooru.donmai.us';
const DANBOORU_UA = { 'User-Agent': 'anime-tcg-bot/1.0 (character import)' };
const slp = (ms: number) => new Promise((r) => setTimeout(r, ms));
const normTag = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

interface DanbooruTag {
  name: string;
  post_count: number;
}

/** Resolve free-text queries to a ranked list of Danbooru tags (category 4=char, 3=series). */
async function resolveDanbooruTags(queries: string[], category: number): Promise<string[]> {
  const seen = new Map<string, number>();
  for (const q of queries) {
    if (!q) continue;
    for (const field of ['name_or_alias_matches', 'name_matches']) {
      try {
        const url = `${DANBOORU}/tags.json?search[${field}]=${encodeURIComponent(q)}&search[category]=${category}&order=count&limit=8`;
        const res = await fetchTimeout(url, 5000, { headers: DANBOORU_UA });
        if (res.ok) {
          for (const t of (await res.json()) as DanbooruTag[]) {
            if (t.post_count > 0) seen.set(t.name, Math.max(seen.get(t.name) ?? 0, t.post_count));
          }
        }
      } catch {
        /* skip this query */
      }
      await slp(250); // be gentle with Danbooru's rate limit
    }
  }
  return [...seen.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name); // count desc
}

/** Pull SFW post images for a character tag, optionally constrained to a series. */
async function danbooruPosts(charTag: string, copyrightTag: string | null): Promise<string[]> {
  const tags = [charTag, copyrightTag, 'rating:general'].filter(Boolean).join(' ');
  const url = `${DANBOORU}/posts.json?tags=${encodeURIComponent(tags)}&limit=20`;
  const res = await fetchTimeout(url, 6000, { headers: DANBOORU_UA });
  if (!res.ok) return [];
  const posts = (await res.json()) as { file_url?: string; large_file_url?: string; file_ext?: string }[];
  const urls: string[] = [];
  for (const p of posts) {
    const u = p.large_file_url || p.file_url;
    if (u && /\.(png|jpe?g|webp)$/i.test(u)) urls.push(u); // skip video/zip posts
  }
  return urls;
}

/**
 * Best-effort Danbooru gallery. Every returned image is SERIES-VERIFIED: we
 * resolve the series to its copyright tag, then only accept a character tag
 * whose posts co-occur with that copyright tag (the `tags=char+copyright` query
 * IS the check). This is what stops a same-named character from another
 * franchise (`levi_(trickcal)` vs `levi_(shingeki_no_kyojin)`) being picked.
 * Without a resolvable series tag we skip Danbooru entirely. Never throws.
 */
async function danbooruGallery(
  name: string,
  series: string,
): Promise<{ images: string[]; verified: boolean; characterTag: string | null }> {
  try {
    const copyrightTag = (await resolveDanbooruTags([normTag(series)], 3))[0] ?? null;
    if (!copyrightTag) return { images: [], verified: false, characterTag: null };

    const words = name.trim().split(/\s+/).filter(Boolean);
    const first = normTag(words[0] ?? name);
    const last = normTag(words[words.length - 1] ?? name);
    // Candidate character tags, most-specific first. Danbooru disambiguates
    // shared names with a `_(copyright)` suffix and lists names family-first,
    // so cover both. Co-occurrence with the copyright tag verifies each.
    const candidates = [...new Set([
      `${first}_(${copyrightTag})`, // e.g. levi_(shingeki_no_kyojin)
      `${last}_(${copyrightTag})`,
      normTag(words.slice().reverse().join(' ')), // family_given, e.g. kamado_nezuko
      normTag(name), // given_family, e.g. gojo_satoru
      first,
    ])];

    for (const cand of candidates) {
      const images = await danbooruPosts(cand, copyrightTag);
      await slp(250);
      if (images.length > 0) return { images: images.slice(0, MAX_GALLERY), verified: true, characterTag: cand };
    }
    return { images: [], verified: false, characterTag: null };
  } catch {
    return { images: [], verified: false, characterTag: null };
  }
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

function seriesMatches(want: string, title: string): boolean {
  const w = want.trim().toLowerCase();
  const t = title.trim().toLowerCase();
  return !!w && !!t && (t === w || t.includes(w) || w.includes(t));
}

/** Lenient AniList candidates: every search hit with a portrait, series-tagged. */
async function anilistCandidates(character: string, series: string): Promise<CharacterCandidate[]> {
  const chars = await searchWithFallbacks(character);
  const out: CharacterCandidate[] = [];
  for (const c of chars) {
    const image = c.image.large || c.image.medium;
    if (!image) continue;
    const titles = mediaTitles(c);
    const matched = titles.find((t) => seriesMatches(series, t));
    out.push({
      source: 'anilist',
      name: c.name.full ?? character,
      nativeName: c.name.native ?? null,
      series: matched ?? titles[0] ?? series,
      image,
      description: cleanDescription(c.description),
      seriesMatch: !!matched,
    });
  }
  return out;
}

/** Best-effort MAL/Jikan candidates (never throws — returns [] when MAL is down). */
async function jikanCandidates(character: string, series: string): Promise<CharacterCandidate[]> {
  try {
    const res = await fetchTimeout(`${JIKAN_ENDPOINT}/characters?q=${encodeURIComponent(character)}&limit=12`, 5000);
    if (!res.ok) return [];
    const chars = ((await res.json()) as { data?: JikanCharacter[] }).data ?? [];
    const out: CharacterCandidate[] = [];
    for (const c of chars) {
      const image = c.images?.jpg?.image_url;
      if (!image) continue;
      const titles = [...(c.anime ?? []).map((a) => a.anime?.title ?? ''), ...(c.manga ?? []).map((m) => m.manga?.title ?? '')].filter(Boolean);
      const matched = titles.find((t) => seriesMatches(series, t));
      out.push({ source: 'mal', name: c.name, nativeName: null, series: matched ?? titles[0] ?? series, image, description: '', seriesMatch: !!matched });
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Lenient character search across AniList + MAL. Returns a ranked candidate list
 * (series matches first) for the admin to pick from — mistyped or wrong-series
 * names still surface close options, since a human confirms before committing.
 */
export async function searchCharacterCandidates(opts: ImportOptions): Promise<CharacterCandidate[]> {
  const [anilist, mal] = await Promise.all([anilistCandidates(opts.character, opts.series), jikanCandidates(opts.character, opts.series)]);
  const merged: CharacterCandidate[] = [];
  const seen = new Set<string>();
  // AniList first (richer: has bios + native names), then MAL fills gaps.
  for (const c of [...anilist, ...mal]) {
    const key = `${normTag(c.name)}|${normTag(c.series)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(c);
  }
  if (merged.length === 0) throw new Error(`No characters found for "${opts.character}". Check the spelling and try again.`);
  // Series matches float to the top; order is otherwise stable (search relevance).
  merged.sort((a, b) => Number(b.seriesMatch) - Number(a.seriesMatch));
  return merged.slice(0, 25); // Discord select menus cap at 25 options
}

/**
 * Assemble a verified multi-source portrait gallery for ONE chosen character:
 * the candidate's own image, then Danbooru (tag-verified), then MAL/Jikan.
 * Returns the deduped gallery plus a human-readable provenance note.
 */
export async function buildGallery(primary: string, name: string, series: string): Promise<{ images: string[]; note: string }> {
  const [danbooru, jikan] = await Promise.all([danbooruGallery(name, series), jikanGallery(name, series)]);
  const images = Array.from(new Set([primary, ...danbooru.images, ...jikan].filter(Boolean))).slice(0, MAX_GALLERY);

  const parts = ['primary portrait'];
  if (danbooru.images.length) {
    parts.push(`${danbooru.images.length} Danbooru (✓ verified same character + series via tag \`${danbooru.characterTag}\`)`);
  }
  if (jikan.length) parts.push(`${jikan.length} MyAnimeList`);
  const note = `${images.length} portrait${images.length === 1 ? '' : 's'} — ${parts.join(', ')}.`;
  return { images, note };
}

/**
 * Read-only stage 1 (CLI convenience): resolve the single best character and
 * assemble its gallery. Interactive callers use searchCharacterCandidates +
 * buildGallery so the admin can disambiguate first.
 */
export async function fetchCharacterPreview(opts: ImportOptions): Promise<CharacterPreview> {
  const rarity = (opts.rarity ?? 'r').toLowerCase();
  if (!(rarity in RARITIES)) {
    throw new Error(`Invalid rarity "${rarity}". Use one of: ${Object.keys(RARITIES).join(', ')}`);
  }
  const best = (await searchCharacterCandidates(opts))[0];
  const slug = opts.slug ? slugify(opts.slug) : slugify(best.name);
  if (!slug) throw new Error('Could not derive a slug — pass one explicitly.');
  const series = opts.series || best.series;
  const { images, note } = await buildGallery(best.image, best.name, series);

  return {
    seed: { slug, name: best.name, series, rarity: rarity as Rarity },
    images,
    description: best.description,
    nativeName: best.nativeName,
    matchedSeries: best.series,
    anilistId: 0,
    galleryNote: note,
  };
}

/**
 * Stage 2: download the chosen portrait to assets/cards/<slug> and register the
 * seed in data/characters.json. Returns whether the character was new.
 */
export async function commitCharacter(seed: CharacterSeed, imageUrl: string): Promise<{ imagePath: string; isNewCharacter: boolean }> {
  const { buffer, ext } = await downloadImage(imageUrl);
  const imagePath = savePortrait(seed.slug, buffer, ext);
  const isNewCharacter = upsertCharacterSeed(seed);
  return { imagePath, isNewCharacter };
}

/**
 * Convenience one-shot (CLI): preview then commit the FIRST gallery image.
 * Interactive callers use fetchCharacterPreview + commitCharacter instead so
 * the user can confirm and pick a portrait.
 */
export async function importCharacter(opts: ImportOptions): Promise<ImportResult> {
  const preview = await fetchCharacterPreview(opts);
  const { imagePath, isNewCharacter } = await commitCharacter(preview.seed, preview.images[0]);
  return {
    seed: preview.seed,
    imagePath,
    description: preview.description,
    nativeName: preview.nativeName,
    matchedSeries: preview.matchedSeries,
    anilistId: preview.anilistId,
    isNewCharacter,
  };
}
