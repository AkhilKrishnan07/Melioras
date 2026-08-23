// Extra character-import providers beyond the default AniList + MAL pair, so
// admins can import from ANY work of fiction — manhwa/manhua sites, games,
// movies/TV, or a series' own Fandom wiki. Each provider returns the same
// CharacterCandidate shape characterImport.ts already ranks/dedupes, and each
// is SCOPED by the typed series so a same-named character from an unrelated
// franchise doesn't surface:
//   'manga'  — MangaDex + MangaUpdates SERIES search (neither has a character
//              DB, so the candidate carries the typed character name + the
//              series cover; real portraits arrive at the gallery stage via
//              Danbooru tag co-occurrence, or an admin upload).
//   'games'  — IGDB character search (real mug shots), series-matched against
//              each character's game list. Needs free Twitch credentials
//              (IGDB_CLIENT_ID / IGDB_CLIENT_SECRET).
//   'movies' — TMDB: resolve the series to movies/TV shows, then match the
//              typed name against each credit's CHARACTER field. Needs a free
//              TMDB_API_KEY.
//   'wiki'   — Fandom: resolve the series to ITS OWN wiki first, then search
//              character pages only inside that wiki (that scoping is the
//              identity guarantee). Keyless; covers any fiction with a wiki.
// The default 'anime' key never reaches searchBySource — characterImport.ts
// handles it inline (AniList + MAL).
import { CharacterCandidate, fetchTimeout, seriesMatches } from './characterImport';

export type ImportSourceKey = 'anime' | 'manga' | 'games' | 'movies' | 'wiki';

export const IMPORT_SOURCES: { key: ImportSourceKey; label: string; description: string }[] = [
  { key: 'anime', label: 'Anime & Manga', description: 'AniList + MyAnimeList — anime, manga, manhwa, manhua (default)' },
  { key: 'manga', label: 'Manhwa / Manhua', description: 'MangaDex + MangaUpdates series search — for titles AniList lacks' },
  { key: 'games', label: 'Games', description: 'IGDB character search (needs IGDB_CLIENT_ID/SECRET in .env)' },
  { key: 'movies', label: 'Movies & TV', description: 'TMDB cast credits (needs TMDB_API_KEY in .env)' },
  { key: 'wiki', label: 'Any fiction (wiki)', description: "Character pages on the series' own Fandom wiki" },
];

export function importSourceLabel(key: ImportSourceKey): string {
  return IMPORT_SOURCES.find((s) => s.key === key)?.label ?? key;
}

export function isImportSourceKey(v: string): v is ImportSourceKey {
  return IMPORT_SOURCES.some((s) => s.key === v);
}

/** Dispatch a non-'anime' source. Providers within a source run in parallel. */
export async function searchBySource(source: ImportSourceKey, character: string, series: string): Promise<CharacterCandidate[]> {
  switch (source) {
    case 'manga': {
      const [dex, mu] = await Promise.all([mangadexCandidates(character, series), mangaupdatesCandidates(character, series)]);
      return [...dex, ...mu];
    }
    case 'games':
      return igdbCandidates(character, series);
    case 'movies':
      return tmdbCandidates(character, series);
    case 'wiki':
      return fandomCandidates(character, series);
    default:
      return []; // 'anime' is handled by characterImport.ts before dispatch
  }
}

/** Title-case a typed character name for display ("sung jinwoo" → "Sung Jinwoo"). */
function titleCase(s: string): string {
  return s
    .trim()
    .split(/\s+/)
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
    .join(' ');
}

/** Decode the handful of HTML entities MangaUpdates titles/descriptions carry. */
function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'");
}

const stripHtml = (s: string) => decodeEntities(s.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')).trim();

// ---------------------------------------------------------------------------
// MangaDex (keyless). Series-level search only — no character endpoint exists,
// so the candidate pairs the typed character name with a verified series match
// and its cover art. The gallery stage's Danbooru lookup (tag co-occurrence
// with the series) supplies actual character portraits.
// ---------------------------------------------------------------------------

interface MangaDexManga {
  id: string;
  attributes: {
    title: Record<string, string>;
    description?: Record<string, string>;
    links?: Record<string, string>;
  };
  relationships?: { type: string; attributes?: { fileName?: string } }[];
}

async function mangadexCandidates(character: string, series: string): Promise<CharacterCandidate[]> {
  try {
    const url =
      'https://api.mangadex.org/manga?limit=8&includes[]=cover_art&contentRating[]=safe&contentRating[]=suggestive' +
      `&order[relevance]=desc&title=${encodeURIComponent(series)}`;
    const res = await fetchTimeout(url, 8000);
    if (!res.ok) return [];
    const data = ((await res.json()) as { data?: MangaDexManga[] }).data ?? [];
    const out: CharacterCandidate[] = [];
    for (const m of data) {
      const title = m.attributes.title.en ?? Object.values(m.attributes.title)[0];
      if (!title) continue;
      const coverFile = m.relationships?.find((r) => r.type === 'cover_art')?.attributes?.fileName;
      if (!coverFile) continue;
      // Prefer a MAL series link when MangaDex knows the mapping (site convention).
      const malManga = m.attributes.links?.mal;
      out.push({
        source: 'mangadex',
        name: titleCase(character),
        nativeName: null,
        series: title,
        image: `https://uploads.mangadex.org/covers/${m.id}/${coverFile}.512.jpg`,
        description:
          `Series matched on MangaDex — the thumbnail is the series COVER, not the character. ` +
          `Pick a Danbooru portrait on the next step or upload your own.`,
        seriesMatch: seriesMatches(series, title),
        sourceUrl: null,
        seriesUrl: malManga ? `https://myanimelist.net/manga/${malManga}` : `https://mangadex.org/title/${m.id}`,
        malId: null,
        anilistId: null,
      });
    }
    return out;
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// MangaUpdates (keyless). Same series-level pattern as MangaDex; strong on
// manhwa/manhua metadata AniList and MangaDex both miss.
// ---------------------------------------------------------------------------

interface MangaUpdatesResult {
  record?: {
    series_id?: number;
    title?: string;
    url?: string;
    description?: string;
    type?: string;
    image?: { url?: { original?: string; thumb?: string } };
  };
}

async function mangaupdatesCandidates(character: string, series: string): Promise<CharacterCandidate[]> {
  try {
    const res = await fetchTimeout('https://api.mangaupdates.com/v1/series/search', 8000, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ search: series, perpage: 8 }),
    });
    if (!res.ok) return [];
    const results = ((await res.json()) as { results?: MangaUpdatesResult[] }).results ?? [];
    const out: CharacterCandidate[] = [];
    for (const r of results) {
      const rec = r.record;
      const title = rec?.title ? decodeEntities(rec.title) : '';
      const image = rec?.image?.url?.original ?? rec?.image?.url?.thumb;
      if (!rec || !title || !image) continue;
      out.push({
        source: 'mangaupdates',
        name: titleCase(character),
        nativeName: null,
        series: title,
        image,
        description:
          `${rec.type ? `${rec.type} · ` : ''}series matched on MangaUpdates — the thumbnail is the series COVER. ` +
          `Pick a Danbooru portrait on the next step or upload your own.`,
        seriesMatch: seriesMatches(series, title),
        sourceUrl: null,
        seriesUrl: rec.url ?? (rec.series_id ? `https://www.mangaupdates.com/series/${rec.series_id}` : null),
        malId: null,
        anilistId: null,
      });
    }
    return out;
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// IGDB (Twitch credentials — free at dev.twitch.tv). IGDB has a REAL character
// database with mug shots. Scoping: each hit's game list is checked against
// the typed series; matches rank first, and when at least one hit matches the
// series the non-matching hits are dropped entirely.
// ---------------------------------------------------------------------------

let igdbToken: { token: string; expiresAt: number } | null = null;

async function igdbAuth(): Promise<{ clientId: string; token: string }> {
  const clientId = process.env.IGDB_CLIENT_ID;
  const secret = process.env.IGDB_CLIENT_SECRET;
  if (!clientId || !secret) {
    throw new Error('Games search needs IGDB credentials — set IGDB_CLIENT_ID and IGDB_CLIENT_SECRET in .env (free Twitch app at dev.twitch.tv/console/apps).');
  }
  if (igdbToken && igdbToken.expiresAt > Date.now() + 60_000) return { clientId, token: igdbToken.token };
  const res = await fetchTimeout(
    `https://id.twitch.tv/oauth2/token?client_id=${encodeURIComponent(clientId)}&client_secret=${encodeURIComponent(secret)}&grant_type=client_credentials`,
    8000,
    { method: 'POST' },
  );
  if (!res.ok) throw new Error(`IGDB (Twitch) auth failed: ${res.status} ${res.statusText} — check IGDB_CLIENT_ID / IGDB_CLIENT_SECRET.`);
  const json = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!json.access_token) throw new Error('IGDB (Twitch) auth returned no token.');
  igdbToken = { token: json.access_token, expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000 };
  return { clientId, token: igdbToken.token };
}

interface IgdbCharacter {
  name?: string;
  description?: string;
  url?: string;
  mug_shot?: { image_id?: string };
  games?: { name?: string; url?: string }[];
}

async function igdbCandidates(character: string, series: string): Promise<CharacterCandidate[]> {
  const { clientId, token } = await igdbAuth();
  const res = await fetchTimeout('https://api.igdb.com/v4/characters', 8000, {
    method: 'POST',
    headers: { 'Client-ID': clientId, Authorization: `Bearer ${token}`, Accept: 'application/json' },
    body: `search "${character.replace(/"/g, '')}"; fields name,description,url,mug_shot.image_id,games.name,games.url; limit 15;`,
  });
  if (!res.ok) throw new Error(`IGDB search failed: ${res.status} ${res.statusText}`);
  const chars = (await res.json()) as IgdbCharacter[];
  const out: CharacterCandidate[] = [];
  for (const c of chars) {
    const imageId = c.mug_shot?.image_id;
    if (!c.name || !imageId) continue; // a portrait is required to be pickable
    const games = c.games ?? [];
    const matched = games.find((g) => g.name && seriesMatches(series, g.name));
    const game = matched ?? games[0];
    out.push({
      source: 'igdb',
      name: c.name,
      nativeName: null,
      series: game?.name ?? series,
      image: `https://images.igdb.com/igdb/image/upload/t_720p/${imageId}.jpg`,
      description: stripHtml(c.description ?? ''),
      seriesMatch: !!matched,
      sourceUrl: c.url ?? null,
      seriesUrl: game?.url ?? null,
      malId: null,
      anilistId: null,
    });
  }
  // Series scoping: once anything matches the typed game, drop the strays.
  const matches = out.filter((c) => c.seriesMatch);
  return matches.length > 0 ? matches.concat(out.filter((c) => !c.seriesMatch).slice(0, 3)) : out;
}

// ---------------------------------------------------------------------------
// TMDB (free API key at themoviedb.org). Scoping is structural: the SERIES is
// resolved to movies/TV shows first, and only credits inside those titles are
// searched — the typed name is matched against each credit's CHARACTER field,
// so an actor of the same name never surfaces. Portrait is the credited
// actor's headshot (fine for live action; upload/Danbooru cover animation).
// ---------------------------------------------------------------------------

const TMDB = 'https://api.themoviedb.org/3';
const TMDB_IMG = 'https://image.tmdb.org/t/p/w500';

interface TmdbTitle {
  id: number;
  title?: string; // movies
  name?: string; // tv
  release_date?: string;
  first_air_date?: string;
  poster_path?: string | null;
}
interface TmdbCast {
  name?: string; // actor
  character?: string;
  profile_path?: string | null;
}

function tmdbKey(): string {
  const key = process.env.TMDB_API_KEY;
  if (!key) throw new Error('Movies & TV search needs a TMDB key — set TMDB_API_KEY in .env (free at themoviedb.org/settings/api).');
  return key;
}

async function tmdbJson<T>(pathAndQuery: string): Promise<T | null> {
  try {
    const sep = pathAndQuery.includes('?') ? '&' : '?';
    const res = await fetchTimeout(`${TMDB}${pathAndQuery}${sep}api_key=${encodeURIComponent(tmdbKey())}`, 8000);
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

/** Strip credit annotations: "Miles Morales (voice)" → "Miles Morales". */
const cleanCredit = (s: string) => s.replace(/\s*\((?:voice|uncredited|archive footage|singing voice)[^)]*\)/gi, '').trim();

async function tmdbCandidates(character: string, series: string): Promise<CharacterCandidate[]> {
  tmdbKey(); // fail fast with the setup hint before any network round-trips
  const [movies, tv] = await Promise.all([
    tmdbJson<{ results?: TmdbTitle[] }>(`/search/movie?include_adult=false&query=${encodeURIComponent(series)}`),
    tmdbJson<{ results?: TmdbTitle[] }>(`/search/tv?include_adult=false&query=${encodeURIComponent(series)}`),
  ]);
  const titles: { kind: 'movie' | 'tv'; t: TmdbTitle }[] = [
    ...(movies?.results ?? []).slice(0, 3).map((t) => ({ kind: 'movie' as const, t })),
    ...(tv?.results ?? []).slice(0, 3).map((t) => ({ kind: 'tv' as const, t })),
  ];
  // Prefer titles that actually match the typed series; fall back to top hits.
  const matched = titles.filter(({ t }) => seriesMatches(series, t.title ?? t.name ?? ''));
  const scoped = (matched.length > 0 ? matched : titles).slice(0, 4);

  const words = character.toLowerCase().split(/\s+/).filter((w) => w.length >= 2);
  const out: CharacterCandidate[] = [];
  for (const { kind, t } of scoped) {
    const credits = await tmdbJson<{ cast?: TmdbCast[] }>(`/${kind}/${t.id}/credits`);
    const titleName = t.title ?? t.name ?? series;
    const year = (t.release_date ?? t.first_air_date ?? '').slice(0, 4);
    const url = `https://www.themoviedb.org/${kind}/${t.id}`;
    for (const cast of credits?.cast ?? []) {
      if (!cast.character) continue;
      const charName = cleanCredit(cast.character);
      const lower = charName.toLowerCase();
      if (!words.some((w) => lower.includes(w))) continue; // typed name must appear in the CHARACTER credit
      const image = cast.profile_path ? `${TMDB_IMG}${cast.profile_path}` : t.poster_path ? `${TMDB_IMG}${t.poster_path}` : null;
      if (!image) continue;
      out.push({
        source: 'tmdb',
        name: charName,
        nativeName: null,
        series: titleName,
        image,
        description: `Played by ${cast.name ?? 'unknown'} in ${titleName}${year ? ` (${year})` : ''}. Portrait is the actor's headshot — swap it on the next step if this is animation.`,
        seriesMatch: seriesMatches(series, titleName),
        sourceUrl: url,
        seriesUrl: url,
        malId: null,
        anilistId: null,
      });
      if (out.length >= 12) return out;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Fandom (keyless — covers any fiction with a wiki). Two-step scoping:
//   1. resolve the SERIES to its own wiki (Fandom community search, with a
//      domain-guess fallback verified via the wiki's MediaWiki API);
//   2. search character pages ONLY inside that wiki (official MediaWiki API),
//      keeping pages that carry a lead image.
// A same-named character from another franchise lives on a different wiki, so
// step 1 is the identity guarantee.
// ---------------------------------------------------------------------------

const slugBase = (s: string) =>
  s
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim();

/** Candidate wiki base URLs for a series, best first. Never throws. */
async function findFandomWikis(series: string): Promise<{ base: string; siteName: string }[]> {
  const found: { base: string; siteName: string }[] = [];
  const seen = new Set<string>();
  const push = (base: string, siteName: string) => {
    const key = base.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      found.push({ base, siteName });
    }
  };

  // 1. Fandom's cross-wiki community search (same endpoint fandom.com's own
  //    search UI uses; undocumented, so failures degrade to domain guessing).
  try {
    const res = await fetchTimeout(
      `https://services.fandom.com/unified-search/community-search?query=${encodeURIComponent(series)}&lang=en&limit=4`,
      6000,
      { headers: { Accept: 'application/json' } },
    );
    if (res.ok) {
      const json = (await res.json()) as { results?: { url?: string; name?: string }[] };
      for (const r of json.results ?? []) {
        if (r.url) push(r.url.replace(/\/$/, ''), r.name ?? series);
        if (found.length >= 2) break;
      }
    }
  } catch {
    /* fall through to guessing */
  }

  // 2. Guess <series-slug>.fandom.com and verify it actually exists.
  if (found.length === 0) {
    const base = slugBase(series);
    const guesses = [...new Set([base.replace(/\s+/g, '-'), base.replace(/[\s-]+/g, '')])].filter(Boolean);
    for (const g of guesses) {
      const domain = `https://${g}.fandom.com`;
      try {
        const res = await fetchTimeout(`${domain}/api.php?action=query&meta=siteinfo&format=json&formatversion=2`, 5000);
        if (res.ok) {
          const json = (await res.json()) as { query?: { general?: { sitename?: string } } };
          const sitename = json.query?.general?.sitename;
          if (sitename) {
            push(domain, sitename);
            break;
          }
        }
      } catch {
        /* try the next guess */
      }
    }
  }
  return found.slice(0, 2);
}

interface FandomPage {
  title?: string;
  fullurl?: string;
  original?: { source?: string };
  thumbnail?: { source?: string };
}

async function fandomCandidates(character: string, series: string): Promise<CharacterCandidate[]> {
  const wikis = await findFandomWikis(series);
  if (wikis.length === 0) {
    throw new Error(`Couldn't find a Fandom wiki for "${series}" — check the series name (it must match the wiki's title).`);
  }
  const out: CharacterCandidate[] = [];
  for (const wiki of wikis) {
    try {
      const url =
        `${wiki.base}/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(character)}` +
        `&gsrlimit=8&gsrnamespace=0&prop=pageimages|info&piprop=original&inprop=url&format=json&formatversion=2`;
      const res = await fetchTimeout(url, 8000);
      if (!res.ok) continue;
      const pages = ((await res.json()) as { query?: { pages?: FandomPage[] } }).query?.pages ?? [];
      for (const p of pages) {
        const image = p.original?.source ?? p.thumbnail?.source;
        if (!p.title || !p.fullurl || !image) continue; // portrait required
        out.push({
          source: 'fandom',
          name: p.title,
          nativeName: null,
          series,
          image,
          description: `Page on the ${wiki.siteName} wiki. Non-character pages can appear — confirm this is the right one.`,
          // The wiki itself was resolved FROM the series, so every page is in-franchise.
          seriesMatch: true,
          sourceUrl: p.fullurl,
          seriesUrl: wiki.base,
          malId: null,
          anilistId: null,
        });
      }
      if (out.length > 0) break; // first wiki with hits wins — it ranked highest for the series
    } catch {
      /* try the next wiki */
    }
  }
  return out;
}
