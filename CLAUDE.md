# Anime TCG Discord Bot

Anime trading card Discord bot. TypeScript + discord.js v14 + Prisma (SQLite dev,
PostgreSQL prod). Mazoku-style rarities (C/R/SR/SSR/UR) and version numbers;
Karuta-style conditions, graded stats (Vanity/Purity/Swiftness/Wellness), and
durability; duels + clan war points. See README.md for architecture and scaling
roadmap.

## Commands

- `npm run dev` — run single-process with hot reload (development)
- `npm run build && npm start` — compiled, sharded (production)
- `npm run deploy` — register slash commands (required after changing command definitions)
- `npm run db:push` / `npm run db:seed` — schema sync / load data/characters.json
- `npm run render:test` — write sample card PNGs to ./render-test/
- `npm run test:e2e` — 30+ isolated-DB checks across game logic; run after any
  logic change

### Testing workflow — tester bot first

New features and fixes are verified on the **tester bot** (a separate Discord
Application, credentials in `.env` as `*_TESTER_1`) before ever touching the
real bot. Use `npm run dev:tester1` / `npm run deploy:tester1` (sets
`BOT_PROFILE=TESTER_1`, see src/config.ts) instead of the plain `dev`/`deploy`
scripts. Only move to the real bot (`npm run dev` / `npm run deploy`) once
the change is confirmed working on the tester bot.

## Conventions

- Game balance knobs live in src/lib/constants.ts, src/lib/rarity.ts, and
  src/lib/stats.ts — don't scatter magic numbers.
- Card stats are COMPUTED on the fly from stored facts (printNumber, condition,
  claimMs, durability) in src/lib/stats.ts — never store derived stats.
- Button/modal customIds are namespaced (`grab:`, `col:`, `colm:`, `bt:`,
  `btm:`, `brn:`, `tg:`, `trd:`, `trdm:`, `dye:`, `dsim:`, `dyi:`, `wl:`,
  `inv:`) and carry ALL state — keep new buttons stateless too (restart/multi-shard safety),
  max 100 chars. Select menus route through the SAME namespacing (src/bot.ts
  has an `isStringSelectMenu()` block mirroring the button one). List
  filter/sort state is packed by src/lib/listFilter.ts into a compact
  `:`-free encoding that rides in `col:`/`colm:`/`dyi:` customIds. `/trade`
  is the
  one deliberate exception: its state (arbitrary items per side) lives in
  the `TradeSession`/`TradeItem` tables, not the customId — see
  src/lib/tradeSession.ts before adding another stateful flow like it.
- Training minigames are plugins: implement Minigame (src/lib/minigames/types.ts),
  register in src/lib/minigames/index.ts, route cards to games in
  data/training.json. Difficulty must scale with card level.
- Three currencies on User: tickets (acquire), balance = Stardust/dust
  (maintain), gems (frames). Frame/dye DEFINITIONS are JSON registries in
  data/frames.json and data/dyes.json (not DB) — cosmetics changes are data
  edits, loaded by src/lib/cosmetics.ts.
- A CardDefinition is ONE (character, rarity, edition) variant. A `Character`
  row groups a character's variants and holds the shared name/series + external
  source links (MAL/AniList, prefer MAL). Multiple rarities per character =
  multiple CardDefinitions sharing `characterId` — gacha/drops are unchanged
  (they still pick a CardDefinition by rarity). `edition` is framework-only
  (always 1). The importer (lib/characterImport.ts commitCharacter writes art +
  data/characters.json; lib/characterRegistry.ts registerCharacterInDb writes
  the DB rows) and `/lookup` (lib/lookupView.ts) are the code that cares about
  the grouping. Burns bump CardDefinition.burnedCount for the /lookup stat.
  Import search sources beyond the default AniList+MAL pair live in
  lib/importSources.ts (manga = MangaDex+MangaUpdates, games = IGDB, movies =
  TMDB, wiki = Fandom) — all return CharacterCandidate and are series-scoped;
  games/movies need IGDB_CLIENT_ID/SECRET / TMDB_API_KEY in .env, the rest are
  keyless. Pass the candidate's `source` as buildGallery's origin so non-anime
  imports skip the Jikan portrait lookup.
- Release queue (src/lib/releaseQueue.ts): admin-staged event-card batches.
  A queued card has NO CardDefinition row until release — that IS the gate
  (drops/gacha/lookup/seed need no filter), so never register a staged card
  early or put it in data/characters.json. The portrait is staged as base64
  TEXT on ReleaseBatchCard (NOT Bytes — backup.ts's JSON dump would break)
  and release replays commitCharacter + registerCharacterInDb via a data:
  URL. Surfaces: `/release` command, `/admin/queue` panel pages, and the
  📦 Queue-to-batch fork in both import wizards. Scheduled releases run on
  the shard-0 ticker (startReleaseTicker) with conditional-updateMany claims.
- Anything that mints cards or moves currency/ownership must use a Prisma
  transaction with conditional updateMany guards (see lib/drops.ts handleGrab,
  lib/tradeSession.ts executeTradeSession) — never check-then-write. Trade
  execution is all-or-nothing: any single item failing its re-check throws
  and the whole session rolls back to status='failed', nothing partial.
- No privileged intents (deliberate, for painless bot verification). Drops use
  message counts, never message content.
- Sandbox is a per-user isolated realm (src/lib/sandbox.ts), NOT a global
  flag — every cooldown check must honor isSandbox(userId), and any command
  that mutates a real card must call isRealCardProtected first. The ban list
  is separate (src/lib/settings.ts). Both cache short-TTL reads from the DB.
- Every card mint/trade must call recordCardEvent (src/lib/cardHistory.ts) in
  the SAME transaction as the ownership change — it's the insert-only log
  behind /cardinfo and the website's /card/:code history table. mintCard
  takes a `source` param ('pull'|'grab'|'admin_gift'); trades log both legs.
- Website + admin panel are one Express server (src/web/server.ts), served by
  shard 0 when DISCORD_CLIENT_SECRET is set — player pages at `/`
  (src/web/player.ts), admin at `/admin` (src/panel/server.ts). Both share
  Discord OAuth (src/web/auth.ts); admin routes additionally require
  BOT_ADMINS membership, re-checked every request. Dailies reset at midnight
  PST (lib/time.ts).
- Automated backups (src/lib/backup.ts) run on shard 0 only: a DMMF-driven full
  JSON snapshot of EVERY table on a tiered schedule (daily→weekly→monthly→
  half-yearly→yearly), gzipped to BACKUP_DIR and mirrored off-site to S3/R2
  (dependency-free SigV4 in src/lib/s3.ts) when BACKUP_S3_* is set. Retention
  prunes each tier. Restore is CLI-only + destructive: `npm run restore:backup
  -- <file> --yes` (wipe+reinsert in FK order, one transaction). The dump is
  DB-agnostic so it round-trips SQLite↔PostgreSQL. On Railway BACKUP_DIR must be
  a mounted volume (ephemeral FS otherwise) — that's why S3 mirroring exists.
- The Docker image is the production artifact and always targets PostgreSQL —
  the checked-in schema.prisma stays sqlite for local dev; the Dockerfile
  patches the provider at build time. docker-entrypoint.sh pushes the schema
  and reseeds characters on every container boot (both idempotent).
- Alt-account detection (src/lib/altDetection.ts) is a heuristic LEAD
  generator for admins (`/admin/flags`), not enforcement — it never bans or
  restricts anyone automatically. It reads completed TradeSession value
  totals (src/lib/tradeValue.ts assigns "points" per item, cards reusing
  burnValue() so the scale stays consistent with the rest of the economy).
  Thresholds are in GAME.alt* (constants.ts) — tune there, not in the
  detection logic itself.
