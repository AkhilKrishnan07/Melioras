// Character importer: given a character name + series, look the character up on
// AniList (free GraphQL API, no key — covers anime / manga / manhwa / manhua),
// enrich portraits + source links from MyAnimeList/Danbooru, and wire it into
// the existing card pipeline. Staged so callers can show a confirm/pick step
// before anything is written:
//   1. searchCharacterCandidates() — lenient fuzzy search → a ranked candidate
//      list (each carries portrait + MAL/AniList source links). No writes.
//   2. buildGallery() — for ONE chosen character, assemble a verified portrait
//      gallery (Danbooru tag-verified + MAL). No writes.
//   3. commitCharacter() — download the chosen portrait, save it per rarity
//      VARIANT to assets/cards/<variant-slug>.<ext>, and persist the character
//      (+ its variants + source links) into data/characters.json. No DB.
// DB registration lives in lib/characterRegistry.ts (registerCharacterInDb) so
// THIS module stays DB-free — the CLI (scripts/import-character.ts) writes JSON
// + art here, then `npm run db:seed` mints. Interactive callers (Discord flow,
// admin site) call registerCharacterInDb after commitCharacter for a live add.
import * as fs from 'fs';
import * as path from 'path';
import { importSourceLabel, ImportSourceKey, searchBySource } from './importSources';
import { RARITIES, Rarity } from './rarity';

const ANILIST_ENDPOINT = 'https://graphql.anilist.co';
const JIKAN_ENDPOINT = 'https://api.jikan.moe/v4';
const MAX_GALLERY = 10;

// ---------------------------------------------------------------------------
// On-disk data/characters.json shape. A character owns one or more rarity/
// edition VARIANTS, each its own droppable CardDefinition. Legacy entries have
// a top-level `rarity` and no `variants` — variantsOf() normalizes both.
// ---------------------------------------------------------------------------
export interface VariantSeed {
  rarity: string;
  slug: string; // per-variant art/definition slug
  edition?: number; // FRAMEWORK for future editions; defaults to 1
}

export interface CharacterFileEntry {
  slug: string; // character-level slug
  name: string;
  series: string;
  sourceUrl?: string | null;
  seriesUrl?: string | null;
  malId?: number | null;
  anilistId?: number | null;
  variants?: VariantSeed[];
  rarity?: string; // LEGACY single-rarity entries
}

/** Resolve an entry's variants, synthesizing one from a legacy `rarity` field. */
export function variantsOf(entry: CharacterFileEntry): VariantSeed[] {
  if (entry.variants?.length) return entry.variants;
  if (entry.rarity) return [{ rarity: entry.rarity, slug: entry.slug, edition: 1 }];
  return [];
}

/** Kept for the render preview seed (slug/name/series/rarity of one variant). */
export interface CharacterSeed {
  slug: string;
  name: string;
  series: string;
  rarity: string;
}

/** Everything needed to commit one character + its chosen rarity variants. */
export interface CommitCharacterInput {
  slug: string; // character-level slug
  name: string;
  series: string;
  sourceUrl?: string | null;
  seriesUrl?: string | null;
  malId?: number | null;
  anilistId?: number | null;
  rarities: string[]; // one or more; [0] is the primary variant (keeps the bare slug)
  imageUrl: string; // portrait applied to each variant (http(s) or data: URL)
}

export interface VariantResult {
  slug: string;
  rarity: string;
  isNew: boolean;
}

export interface CharacterPreview {
  seed: CharacterSeed;
  images: string[];
  description: string;
  nativeName: string | null;
  matchedSeries: string;
  anilistId: number;
  sourceUrl: string | null;
  seriesUrl: string | null;
  malId: number | null;
  galleryNote: string;
}

export interface ImportResult {
  seed: CharacterSeed;
  imagePath: string;
  description: string;
  nativeName: string | null;
  matchedSeries: string;
  anilistId: number;
  sourceUrl: string | null;
  seriesUrl: string | null;
  isNewCharacter: boolean;
}

export interface ImportOptions {
  character: string;
  series: string;
  rarity?: string; // defaults to 'r'
  slug?: string; // override the auto-generated slug
  source?: ImportSourceKey; // where to search (default 'anime' = AniList + MAL)
}

/**
 * One fuzzy search hit the admin can pick from. Search is deliberately lenient
 * (typos, wrong series, partial names all still surface options) because a human
 * reviews and confirms before anything is committed. `source` records which
 * provider produced the hit — extra providers live in lib/importSources.ts.
 */
export type CandidateSource = 'anilist' | 'mal' | 'mangadex' | 'mangaupdates' | 'fandom' | 'igdb' | 'tmdb';

export interface CharacterCandidate {
  source: CandidateSource;
  name: string;
  nativeName: string | null;
  series: string; // representative series for this character
  image: string; // primary portrait URL
  description: string;
  seriesMatch: boolean; // true when `series` matched the requested series (used for ranking)
  sourceUrl: string | null; // character bio page (MAL preferred, AniList fallback)
  seriesUrl: string | null; // series page
  malId: number | null;
  anilistId: number | null;
}

/** fetch() with an abort timeout so a slow/flaky upstream (Jikan) can't hang. */
export async function fetchTimeout(url: string, ms: number, init?: RequestInit): Promise<Response> {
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

/**
 * Slug for one rarity variant. The PRIMARY rarity keeps the bare character slug
 * (so existing/single-rarity art at assets/cards/<slug> keeps working); extra
 * rarities get a `-<rarity>` suffix.
 */
export function variantSlug(charSlug: string, rarity: string, isPrimary: boolean): string {
  return isPrimary ? charSlug : `${charSlug}-${rarity.toLowerCase()}`;
}

/** Validate/dedupe a rarity list, preserving order; never returns empty. */
export function normalizeRarities(rarities: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of rarities) {
    const r = (raw || '').toLowerCase().trim();
    if (r && r in RARITIES && !seen.has(r)) {
      seen.add(r);
      out.push(r);
    }
  }
  if (out.length === 0) out.push('r');
  return out;
}

interface AniListMediaNode {
  id: number;
  idMal: number | null;
  siteUrl: string | null;
  title: { romaji: string | null; english: string | null; native: string | null };
}

interface AniListCharacter {
  id: number;
  siteUrl: string | null;
  name: { full: string | null; native: string | null };
  image: { large: string | null; medium: string | null };
  description: string | null;
  media: { nodes: AniListMediaNode[] };
}

const SEARCH_QUERY = `
query ($search: String) {
  Page(perPage: 15) {
    characters(search: $search, sort: SEARCH_MATCH) {
      id
      siteUrl
      name { full native }
      image { large medium }
      description
      media(perPage: 25, sort: POPULARITY_DESC) {
        nodes { id idMal siteUrl title { romaji english native } }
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

function nodeTitle(n: AniListMediaNode): string {
  return n.title.english || n.title.romaji || n.title.native || '';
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

/** Map a MIME type to a normalized file extension. */
function mimeExt(mime: string): string {
  if (mime.includes('png')) return '.png';
  if (mime.includes('webp')) return '.webp';
  if (mime.includes('jpeg') || mime.includes('jpg')) return '.jpg';
  return '';
}

/**
 * Fetch an image into a Buffer + normalized extension. Handles both remote
 * http(s) URLs and inline `data:` URLs (admin uploads ride in as base64).
 */
export async function downloadImage(url: string): Promise<{ buffer: Buffer; ext: string }> {
  if (url.startsWith('data:')) {
    const comma = url.indexOf(',');
    if (comma === -1) throw new Error('Malformed data URL');
    const meta = url.slice(5, comma); // e.g. "image/png;base64"
    const payload = url.slice(comma + 1);
    const isB64 = /;base64/i.test(meta);
    const mime = meta.split(';')[0] || '';
    const buffer = isB64 ? Buffer.from(payload, 'base64') : Buffer.from(decodeURIComponent(payload), 'utf-8');
    if (buffer.length === 0) throw new Error('Uploaded image is empty');
    return { buffer, ext: mimeExt(mime) || '.png' };
  }
  const res = await fetchTimeout(url, 15000);
  if (!res.ok) throw new Error(`Image download failed: ${res.status} ${res.statusText}`);
  const buffer = Buffer.from(await res.arrayBuffer());
  const ctype = res.headers.get('content-type') ?? '';
  const fromType = mimeExt(ctype);
  const fromUrl = (url.match(/\.(png|jpe?g|webp)(?:\?|$)/i)?.[1] ?? '').toLowerCase().replace('jpeg', 'jpg');
  const ext = fromType || (fromUrl ? `.${fromUrl}` : '.jpg');
  return { buffer, ext };
}

/** Write portrait bytes to assets/cards/<slug>.<ext>, clearing stale variants. */
export function savePortraitBuffer(slug: string, buffer: Buffer, ext: string): string {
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
  anime?: { anime?: { mal_id?: number; title?: string } }[];
  manga?: { manga?: { mal_id?: number; title?: string } }[];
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

// ---------------------------------------------------------------------------
// data/characters.json persistence (no DB here — see lib/characterRegistry.ts).
// ---------------------------------------------------------------------------

function charactersFile(): string {
  return path.join(process.cwd(), 'data', 'characters.json');
}

function readCharacters(): CharacterFileEntry[] {
  return JSON.parse(fs.readFileSync(charactersFile(), 'utf-8')) as CharacterFileEntry[];
}

function writeCharacters(list: CharacterFileEntry[]): void {
  fs.writeFileSync(charactersFile(), JSON.stringify(list, null, 2) + '\n');
}

export function seriesMatches(want: string, title: string): boolean {
  const w = want.trim().toLowerCase();
  const t = title.trim().toLowerCase();
  return !!w && !!t && (t === w || t.includes(w) || w.includes(t));
}

/** Lenient AniList candidates: every search hit with a portrait, series-tagged + linked. */
async function anilistCandidates(character: string, series: string): Promise<CharacterCandidate[]> {
  const chars = await searchWithFallbacks(character);
  const out: CharacterCandidate[] = [];
  for (const c of chars) {
    const image = c.image.large || c.image.medium;
    if (!image) continue;
    const nodes = c.media.nodes ?? [];
    const matchedNode = nodes.find((n) => seriesMatches(series, nodeTitle(n)));
    const node = matchedNode ?? nodes[0];
    const title = node ? nodeTitle(node) || series : series;
    // Prefer a MAL series URL (via AniList's idMal) over AniList's own siteUrl.
    const seriesUrl = node ? (node.idMal ? `https://myanimelist.net/anime/${node.idMal}` : node.siteUrl) : null;
    out.push({
      source: 'anilist',
      name: c.name.full ?? character,
      nativeName: c.name.native ?? null,
      series: matchedNode ? title : title || series,
      image,
      description: cleanDescription(c.description),
      seriesMatch: !!matchedNode,
      sourceUrl: c.siteUrl ?? null, // AniList has no MAL character id; use its own page
      seriesUrl: seriesUrl ?? null,
      malId: null,
      anilistId: c.id,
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
      const animeArr = c.anime ?? [];
      const mangaArr = c.manga ?? [];
      const titles = [...animeArr.map((a) => a.anime?.title ?? ''), ...mangaArr.map((m) => m.manga?.title ?? '')].filter(Boolean);
      const matchedAnime = animeArr.find((a) => a.anime?.title && seriesMatches(series, a.anime.title));
      const matchedManga = !matchedAnime ? mangaArr.find((m) => m.manga?.title && seriesMatches(series, m.manga.title)) : undefined;
      const matchedTitle = matchedAnime?.anime?.title ?? matchedManga?.manga?.title;
      const malAnimeId = matchedAnime?.anime?.mal_id ?? animeArr[0]?.anime?.mal_id ?? null;
      const malMangaId = matchedManga?.manga?.mal_id ?? null;
      const seriesUrl = malAnimeId
        ? `https://myanimelist.net/anime/${malAnimeId}`
        : malMangaId
          ? `https://myanimelist.net/manga/${malMangaId}`
          : null;
      out.push({
        source: 'mal',
        name: c.name,
        nativeName: null,
        series: matchedTitle ?? titles[0] ?? series,
        image,
        description: '',
        seriesMatch: !!matchedTitle,
        sourceUrl: `https://myanimelist.net/character/${c.mal_id}`,
        seriesUrl,
        malId: c.mal_id,
        anilistId: null,
      });
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Lenient character search. The default 'anime' source queries AniList + MAL;
 * other sources (manga sites, games, movies, Fandom wikis) are dispatched to
 * lib/importSources.ts. Returns a ranked candidate list (series matches first)
 * for the admin to pick from — mistyped or wrong-series names still surface
 * close options, since a human confirms before committing.
 */
export async function searchCharacterCandidates(opts: ImportOptions): Promise<CharacterCandidate[]> {
  const source = opts.source ?? 'anime';
  let found: CharacterCandidate[];
  if (source === 'anime') {
    // AniList first (richer: has bios + native names), then MAL fills gaps.
    const [anilist, mal] = await Promise.all([anilistCandidates(opts.character, opts.series), jikanCandidates(opts.character, opts.series)]);
    found = [...anilist, ...mal];
  } else {
    found = await searchBySource(source, opts.character, opts.series);
  }
  const merged: CharacterCandidate[] = [];
  const seen = new Set<string>();
  for (const c of found) {
    const key = `${normTag(c.name)}|${normTag(c.series)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(c);
  }
  if (merged.length === 0) {
    throw new Error(
      `No characters found for "${opts.character}" via ${importSourceLabel(source)}. Check the spelling` +
        (source === 'anime' ? ' — or try another source (games / movies / wiki) for non-anime characters.' : ' and the series name, then try again.'),
    );
  }
  // Series matches float to the top; order is otherwise stable (search relevance).
  merged.sort((a, b) => Number(b.seriesMatch) - Number(a.seriesMatch));
  return merged.slice(0, 25); // Discord select menus cap at 25 options
}

/**
 * Assemble a verified multi-source portrait gallery for ONE chosen character:
 * the candidate's own image, then Danbooru (tag-verified), then MAL/Jikan.
 * `origin` is the candidate's provider — for non-anime origins (wiki, games,
 * movies) the MAL lookup is skipped, since Jikan's name search would surface a
 * same-named ANIME character's portraits. Danbooru stays for every origin: its
 * gallery is series-verified by tag co-occurrence, so it simply returns [] when
 * the franchise has no booru presence. Returns the deduped gallery plus a
 * human-readable provenance note.
 */
export async function buildGallery(
  primary: string,
  name: string,
  series: string,
  origin?: CandidateSource,
): Promise<{ images: string[]; note: string }> {
  const useJikan = !origin || origin === 'anilist' || origin === 'mal';
  const [danbooru, jikan] = await Promise.all([
    danbooruGallery(name, series),
    useJikan ? jikanGallery(name, series) : Promise.resolve([]),
  ]);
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
 * Read-only stage (CLI convenience): resolve the single best character and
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
  const { images, note } = await buildGallery(best.image, best.name, series, best.source);

  return {
    seed: { slug, name: best.name, series, rarity: rarity as Rarity },
    images,
    description: best.description,
    nativeName: best.nativeName,
    matchedSeries: best.series,
    anilistId: best.anilistId ?? 0,
    sourceUrl: best.sourceUrl,
    seriesUrl: best.seriesUrl,
    malId: best.malId,
    galleryNote: note,
  };
}

/**
 * Commit a character to disk: download the chosen portrait once, write it for
 * each rarity variant (assets/cards/<variant-slug>.<ext>), and upsert the
 * character (+ its variants + source links) into data/characters.json. NO DB —
 * interactive callers follow up with registerCharacterInDb() for a live add;
 * the CLI runs `npm run db:seed`.
 */
export async function commitCharacter(
  input: CommitCharacterInput,
): Promise<{ characterSlug: string; imagePath: string; variants: VariantResult[] }> {
  const rarities = normalizeRarities(input.rarities);
  const { buffer, ext } = await downloadImage(input.imageUrl);

  const list = readCharacters();
  const existing = list.find((e) => e.slug === input.slug);
  const priorVariants = existing ? variantsOf(existing) : [];
  const mergedVariants: VariantSeed[] = priorVariants.map((v) => ({ ...v }));
  const results: VariantResult[] = [];
  let imagePath = '';

  rarities.forEach((rarity, i) => {
    const slug = variantSlug(input.slug, rarity, i === 0);
    const dest = savePortraitBuffer(slug, buffer, ext);
    if (i === 0) imagePath = dest;
    const prior = priorVariants.find((v) => v.rarity === rarity && (v.edition ?? 1) === 1);
    results.push({ slug, rarity, isNew: !prior });
    const mi = mergedVariants.findIndex((v) => v.rarity === rarity && (v.edition ?? 1) === 1);
    const record: VariantSeed = { rarity, slug, edition: 1 };
    if (mi >= 0) mergedVariants[mi] = record;
    else mergedVariants.push(record);
  });

  const entry: CharacterFileEntry = {
    slug: input.slug,
    name: input.name,
    series: input.series,
    sourceUrl: input.sourceUrl ?? existing?.sourceUrl ?? null,
    seriesUrl: input.seriesUrl ?? existing?.seriesUrl ?? null,
    malId: input.malId ?? existing?.malId ?? null,
    anilistId: input.anilistId ?? existing?.anilistId ?? null,
    variants: mergedVariants,
  };
  const idx = list.findIndex((e) => e.slug === input.slug);
  if (idx >= 0) list[idx] = entry;
  else list.push(entry);
  writeCharacters(list);

  return { characterSlug: input.slug, imagePath, variants: results };
}

/**
 * Convenience one-shot (CLI): preview then commit the FIRST gallery image at a
 * single rarity. Interactive callers use searchCharacterCandidates + buildGallery
 * + commitCharacter so the admin can confirm, edit, and pick a portrait.
 */
export async function importCharacter(opts: ImportOptions): Promise<ImportResult> {
  const preview = await fetchCharacterPreview(opts);
  const { imagePath, variants } = await commitCharacter({
    slug: preview.seed.slug,
    name: preview.seed.name,
    series: preview.seed.series,
    sourceUrl: preview.sourceUrl,
    seriesUrl: preview.seriesUrl,
    malId: preview.malId,
    anilistId: preview.anilistId || null,
    rarities: [preview.seed.rarity],
    imageUrl: preview.images[0],
  });
  return {
    seed: preview.seed,
    imagePath,
    description: preview.description,
    nativeName: preview.nativeName,
    matchedSeries: preview.matchedSeries,
    anilistId: preview.anilistId,
    sourceUrl: preview.sourceUrl,
    seriesUrl: preview.seriesUrl,
    isNewCharacter: variants[0]?.isNew ?? true,
  };
}
