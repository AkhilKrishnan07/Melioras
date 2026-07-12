# Anime TCG Discord Bot

A Karuta-style anime trading card game bot: cards drop automatically while people
chat, players race to grab them, pull from the gacha, trade, and climb leaderboards.
Built with TypeScript, discord.js v14, and Prisma — architected from day one to
scale to thousands of servers.

## Features

- 🎴 **Activity drops** — after N messages in a server, 3 cards drop with grab
  buttons. First click wins (race-safe at the database level).
- ⚔️ **Battles** — `/battle` duels in the spirit of Karuta's dojo/clan wars:
  challenge a player, they pick their fighter, and cards clash using their
  graded stats. Winners earn currency; both cards lose durability.
- 🏯 **Clans** — `/clan create/join`; every duel earns war points for your clan
  and the clan leaderboard tracks the war.
- 🎰 **Gacha pulls** — `/pull` spends Tickets on a weighted-rarity roll.
- 💰 **Three currencies, Karuta-style** — 🎟️ Tickets acquire (pulls, bought
  drops, clans; from dailies/battles/seasons), ✨ Stardust maintains (repairs,
  upgrades, dyes; from burning cards), 💎 Gems buy frames (from dailies and
  war season placements).
- 🔥 **Burning** — `/burn` destroys a card for Stardust, scaled by rarity and
  condition (with a confirmation step).
- 🎟️ **Bought drops** — `/drop` spends Tickets to summon an extra drop; the
  buyer gets an exclusive first-grab window.
- 🖼️ **Frames & dyes** — a data-driven cosmetics system (`/shop`, `/frame`,
  `/dye`). Frames are inventory items applied to one card at a time; dyes are
  consumables that recolor the border. Cosmetics raise the card's Style grade.
- 🎮 **Training minigames** — `/train` levels cards up to Lv10 through skill
  minigames (Memory Trial, Quick Draw). Each level costs more Stardust and
  makes the game harder; each level makes the card hit harder (ATK roughly
  doubles by Lv10). Minigames are pluggable — [data/training.json](data/training.json)
  decides which game each card uses, so event cards can get their own game.
- 🔄 **Trading** — `/trade` offers with accept/decline buttons and atomic swaps.
- 📚 **Collections** — paginated `/collection` browsing, `/view` card inspector
  with full stat breakdown.
- 🏆 **Leaderboards** — top collectors, richest players, top clans.
- 🖼️ **Rendered card images** — rarity frames, version badges, condition stars,
  and procedurally generated art; drop real art into `assets/cards/<slug>.png`
  to override it.
- ⚙️ **Per-server config** — admins tune drop channel/frequency/cooldown via `/setup`.
- 🎨 **Rich UI** — embeds with card renders everywhere, one-click "Pull again"
  buttons, and **custom application emojis** (currency icons + rarity chips)
  that the bot draws with canvas and uploads to itself on first startup
  (see [src/lib/emojis.ts](src/lib/emojis.ts) — add new ones there).
- 🌈 **Morphs** — a rare mint-time roll (3%) gives a card a permanent color
  variant: random hue shift plus possible abnormality (Black & White,
  Inverted, Sepia, Vivid). The recolor applies to the whole render — frames
  included — and morphs burn for 3× dust.
- 🪪 **Profiles & banners** — `/profile` renders a Mazoku-style profile card:
  equipped banner, avatar, currencies, clan, and your best card as the
  showcase. Banners are gem-bought cosmetics in [data/banners.json](data/banners.json)
  (`/shop banners`, `/banner buy/equip`); drop a PNG at
  `assets/banners/<slug>.png` for custom art.
- 🧪 **Sandbox realm** — admins grant eligibility; testers toggle it
  themselves with `/sandbox on|off`. Inside: no cooldowns, and everything is
  isolated — sandbox mints are tagged, never consume real version numbers,
  real cards are read-only, trades/clan changes are blocked, and battles only
  pair sandbox users. Exiting wipes all sandbox gains and restores a snapshot
  of the real wallet/banner/cooldowns: **nothing transfers**.
  `/sandbox pull100` mass-tests the gacha with a rarity-distribution summary.
- ✅ **E2E test suite** — `npm run test:e2e` runs 25 checks against an
  isolated database: minting, stats, economy math, race guards, minigame
  routing, morphs, sandbox/bans, cosmetics, and all five renderers.

## The card system

**Rarities (Mazoku-style):** ⚪ C → 🔵 R → 🟣 SR → 🟡 SSR → 🔴 UR, with pull
weights 50 / 30 / 13 / 5.5 / 1.5.

**Versions (Mazoku-style):** every copy of a character gets an incrementing
version number — the first Aria Celeste ever minted is `v1`, the next `v2`, and
so on. Low versions are the status symbols that drive the collecting loop.

**Conditions (Karuta-style):** rolled once at claim — Mint ★★★★ (10%),
Excellent ★★★☆ (20%), Good ★★☆☆ (40%), Poor ★☆☆☆ (20%), Damaged ☆☆☆☆ (10%).

**Stats:** each card's combat stats (Power → ATK/HP/SPD) come from its rarity
baseline scaled by four graded modifiers, S/A/B/C/F:

| Modifier | Determined by |
| --- | --- |
| **Vanity** | Version number — v1–9 is S, v10–99 A, v100–499 B, v500–999 C, v1000+ F |
| **Purity** | Condition rolled at claim — Mint S … Damaged F |
| **Swiftness** | How fast the drop was grabbed — under 3s is S, over 30s F (gacha pulls get a neutral B) |
| **Wellness** | S when healthy, F when injured — an injured card cannot battle |
| **Style** | Cosmetics — dye C, frame B, frame+dye A, premium frame+dye S (flat power bonus) |

**Durability:** every battle wears cards down (winner −8, loser −15). At 0 the
card is injured 🤕 and benched until repaired with `/repair` (5 Stardust per
point). Worn cards also fight below their peak, so maintenance matters.

The whole balance sheet lives in [src/lib/constants.ts](src/lib/constants.ts),
[src/lib/rarity.ts](src/lib/rarity.ts), and [src/lib/stats.ts](src/lib/stats.ts).

## Quick start

**Prerequisites:** Node.js 18+ (you have 24 ✅).

### 1. Create the Discord application

1. Go to https://discord.com/developers/applications → **New Application**.
2. **Bot** tab → **Reset Token** → copy it (shown only once).
3. **General Information** tab → copy the **Application ID**.
4. No privileged intents are needed — leave Presence/Server Members/Message
   Content **off**. (This is deliberate: it makes bot verification at 100+
   servers much easier.)

### 2. Configure and run

```powershell
# Fill in DISCORD_TOKEN and DISCORD_CLIENT_ID (a placeholder .env already exists)
notepad .env

npm install          # if you haven't already
npm run db:push      # create the database
npm run db:seed      # load the 40 starter characters
npm run deploy       # register slash commands with Discord
npm run dev          # start the bot (auto-restarts on code changes)
```

Tip: set `DEV_GUILD_ID` in `.env` to your test server's ID before `npm run deploy`
— commands then update instantly instead of taking up to an hour globally.

### 4. Deploy to a hosted service (Fly.io)

This repo supports production deployment with Docker. The easiest hosted option is Fly.io, which can run the Discord bot plus the website on a single container.

1. Install `flyctl`: https://fly.io/docs/hands-on/install-flyctl/
2. Log in and create an app:
   ```powershell
   flyctl auth login
   flyctl apps create meliora-tcg-bot
   ```
3. Provision Postgres:
   ```powershell
   flyctl postgres create --name meliora-tcg-db
   ```
4. Configure your secrets:
   ```powershell
   flyctl secrets set DISCORD_TOKEN=your_token DISCORD_CLIENT_ID=your_client_id DISCORD_CLIENT_SECRET=your_client_secret DATABASE_URL=postgresql://tcg:<password>@<host>:<port>/tcg PANEL_PUBLIC_URL=https://meliora-tcg-bot.fly.dev
   ```
5. Deploy:
   ```powershell
   flyctl deploy
   ```

After deployment, Fly will route HTTP traffic to the bot's web server and provide a stable public URL. Update the `PANEL_PUBLIC_URL` secret with the actual Fly URL shown by the deploy output.

> If you prefer another host, the same Docker image also works on Render, Railway, or any server that supports Node.js and Docker.

### 4. Invite the bot

Replace `YOUR_APP_ID` and open in a browser:

```
https://discord.com/oauth2/authorize?client_id=YOUR_APP_ID&scope=bot+applications.commands&permissions=346112
```

(That permission set = View Channels, Send Messages, Embed Links, Attach Files,
Read Message History.)

Then chat in the server — after ~15 messages a drop appears. `/help` shows players
how to play; `/setup` lets admins configure drops.

## Commands

| Command | What it does |
| --- | --- |
| `/daily` | Claim 5 Tickets + 200 Stardust + 1 Gem (resets at midnight PST) |
| `/pull` | Spend 1 Ticket on a gacha pull |
| `/drop` | Spend 2 Tickets to summon an extra drop (buyer gets first pick) |
| `/burn <code>` | Destroy a card for Stardust (rarity × condition) |
| `/shop frames\|dyes` | Browse cosmetics |
| `/frame buy\|apply\|remove\|inventory` | Gem-bought frames, movable between your cards |
| `/dye apply\|remove` | Stardust-bought dyes, consumed on use |
| `/battle <opponent> <card>` | Challenge a duel — they accept and pick their card via a popup |
| `/train <card>` | Level a card via a minigame — cost and difficulty rise per level |
| `/repair <code>` | Restore a worn/injured card to 100% durability |
| `/clan create\|join\|leave\|info\|leaderboard` | Clan management and war standings |
| `/collection [user]` | Browse a collection, 10 cards per page |
| `/view <code>` | Inspect a card: art, version, condition, grades, combat stats |
| `/trade <with> <give> <receive>` | Offer a card swap |
| `/inventory [user]` | Currencies, card count, and frames in one view |
| `/leaderboard [type]` | Top collectors or richest players |
| `/setup channel\|frequency\|cooldown\|view` | Drop configuration — server managers and `BOT_ADMINS` only |
| `/help` | Player guide |

## How it's architected (and why it scales)

```
src/
  index.ts            production entry — ShardingManager, one process per shard
  bot.ts              shard entry — Discord client + interaction router
  deploy-commands.ts  slash command registration
  commands/           one file per slash command
  lib/
    drops.ts          activity counting, drop spawning, race-safe grabs
    mint.ts           card minting (print numbers, unique codes)
    trade.ts          stateless trade accept/decline
    render.ts         canvas card image rendering
    guildConfig.ts    per-guild settings with a 5-minute cache
prisma/schema.prisma  data model (SQLite dev → PostgreSQL prod)
data/characters.json  the card pool — edit this to add characters
```

Key decisions that matter at scale:

- **Sharding-ready from day one.** Discord *requires* sharding at 2,500 servers.
  `npm start` runs the `ShardingManager`, which spawns however many shard
  processes Discord says you need. Per-guild state (message counters) is safe
  in process memory because Discord pins each guild to exactly one shard.
- **No privileged intents.** Drops trigger on message *count*, not content, so
  the bot never needs the Message Content intent. At 100 servers Discord makes
  you go through verification — not needing privileged intents makes that a
  formality instead of an interrogation.
- **Stateless buttons.** Trades, grabs, and pagination encode all their state in
  the button's `customId`. Nothing is held in memory, so restarts and
  multi-shard deployments never orphan an interaction.
- **Database-level race safety.** When 5 people click "grab" simultaneously,
  a conditional `UPDATE … WHERE claimedById IS NULL` guarantees exactly one
  winner. Same pattern protects `/pull` (can't spend the same balance twice)
  and trades (ownership re-verified inside the transaction).

## Administration

**Web admin panel** — set `DISCORD_CLIENT_SECRET` in `.env` and the bot serves
a panel at `http://127.0.0.1:3117` (shard 0 only; `PANEL_PORT`/`PANEL_HOST` to
change). Features: 🧪 **per-user sandbox** (flagged testers skip ALL cooldowns
— dailies, grabs, battles, drop rate — while everyone else plays normally),
💰 give/take any currency from any user, 🎁 mint any card to a user, remove
cards, and the 🚫 **ban list** (banned users can't use any command or button).
The panel binds to localhost — put a TLS reverse proxy in front before
exposing it publicly.

**Panel login** — **Discord OAuth only**: click "Log in with Discord", and
access is granted purely by whether that account is on the `BOT_ADMINS` list.
Admin membership is re-checked on every request, so removing someone from
`BOT_ADMINS` locks out their session instantly. No panel password is needed;
`ADMIN_PANEL_SECRET` is an optional break-glass fallback only. Session cookies
are signed with a key derived from the bot's own credentials.

**Bot admins** — `BOT_ADMINS` (comma-separated user IDs) may use `/setup` in
any server. `/setup` is hard-gated to server managers + bot admins.

## Scaling roadmap

| Stage | What to do |
| --- | --- |
| **0–100 servers** | What you have now works as-is: `npm run dev` or a single VPS with SQLite. Focus on game feel, not infra. |
| **~75 servers** | Apply for [bot verification](https://support.discord.com/hc/en-us/articles/360040720412) *before* hitting the 100-server cap. No privileged intents = easy approval. |
| **100–2,500 servers** | Move to PostgreSQL: change `provider = "postgresql"` in [prisma/schema.prisma](prisma/schema.prisma), update `DATABASE_URL`, run `npm run db:push && npm run db:seed`. Deploy with `docker compose up -d --build` (bot + Postgres included). Add daily DB backups (`pg_dump` cron). |
| **2,500+ servers** | Sharding becomes mandatory — you're already running it via `npm start`. Move per-user cooldowns and hot caches to Redis if you see cross-shard drift. Watch memory per shard (~150–300 MB each). |
| **10,000+ servers** | Split shards across multiple machines (`ShardingManager` supports `shardList` per host, or move to a process-per-container model with [discord-hybrid-sharding](https://github.com/meister03/discord-hybrid-sharding)). Put card images behind a CDN instead of re-rendering (render once per definition, cache the PNG). Read replicas for leaderboard queries. |

Other production notes:

- **Hosting:** any $10–20/mo VPS (Hetzner, DigitalOcean) runs this comfortably
  to thousands of servers. Free tiers (Replit etc.) will not survive real traffic.
- **Rate limits:** discord.js queues and respects them automatically. The drop
  cooldown per guild is your main lever if you ever get close.
- **Content licensing:** the seed characters are original. If you add real anime
  characters and art, be aware large bots have received DMCA takedowns for
  mass-using copyrighted images — commissioned/original art is the safe path.

## Adding your own content

**Cards:**

1. Add entries to [data/characters.json](data/characters.json) (`slug` must be unique).
2. Optionally drop art at `assets/cards/<slug>.png` (see [assets/cards/README.md](assets/cards/README.md)).
3. Run `npm run db:seed` — it upserts, so re-running is always safe.

**Frames and dyes** are pure data — no database step at all:

- Add a frame to [data/frames.json](data/frames.json) (slug, name, gem price,
  two gradient colors, optional `"premium": true`) and restart. For fully
  custom artwork, also drop a transparent overlay PNG at
  `assets/frames/<slug>.png` — it's composited over the whole card.
- Add a dye to [data/dyes.json](data/dyes.json) (slug, name, hex color,
  Stardust price) and restart.

**Training minigames** are plugins:

1. Implement the `Minigame` interface in a new file under
   [src/lib/minigames/](src/lib/minigames/) (see `types.ts` — two methods:
   `start` opens the game, `onButton` handles its clicks; keep state in
   customIds).
2. Register it in [src/lib/minigames/index.ts](src/lib/minigames/index.ts).
3. Route cards to it in [data/training.json](data/training.json) — match by
   slug, series, or rarity (first match wins), or set it as the default.
   Example: the shipped config sends all Neon Ronin cards to Quick Draw.
