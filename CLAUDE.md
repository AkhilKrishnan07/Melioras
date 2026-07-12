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

## Conventions

- Game balance knobs live in src/lib/constants.ts, src/lib/rarity.ts, and
  src/lib/stats.ts — don't scatter magic numbers.
- Card stats are COMPUTED on the fly from stored facts (printNumber, condition,
  claimMs, durability) in src/lib/stats.ts — never store derived stats.
- Button/modal customIds are namespaced (`grab:`, `tr:`, `col:`, `bt:`, `btm:`,
  `brn:`, `tg:`) and carry ALL state — keep new buttons stateless too
  (restart/multi-shard safety), max 100 chars.
- Training minigames are plugins: implement Minigame (src/lib/minigames/types.ts),
  register in src/lib/minigames/index.ts, route cards to games in
  data/training.json. Difficulty must scale with card level.
- Three currencies on User: tickets (acquire), balance = Stardust/dust
  (maintain), gems (frames). Frame/dye DEFINITIONS are JSON registries in
  data/frames.json and data/dyes.json (not DB) — cosmetics changes are data
  edits, loaded by src/lib/cosmetics.ts.
- Anything that mints cards or moves currency/ownership must use a Prisma
  transaction with conditional updateMany guards (see lib/drops.ts handleGrab,
  lib/trade.ts) — never check-then-write.
- No privileged intents (deliberate, for painless bot verification). Drops use
  message counts, never message content.
- Global flags (sandbox mode) and the ban list live in DB via src/lib/settings.ts
  with short TTL caches — every cooldown check must honor isSandbox(), and the
  interaction router blocks banned users before dispatch.
- Web admin panel: src/panel/server.ts, served by shard 0 when
  ADMIN_PANEL_SECRET is set. Dailies reset at midnight PST (lib/time.ts).
