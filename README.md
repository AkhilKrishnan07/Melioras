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
- 🏟️ **Ranked** — `/ranked join` plays an **instant, async** match against a
  snapshot of a similar-rank player from the season's pool (no waiting for a
  live opponent; only your rating moves). Visible tiers are **percentile-learned
  and self-adjusting** — the cutoffs re-learn from the whole population so the
  distribution stays ~Master top 1% / Diamond top 10% / … / Bronze top 90% /
  Unranked bottom 10%. Hidden Elo MMR, self-tuning search width + K-factor,
  seasons with auto-paid tier + placement rewards.
- 🏯 **Clans** — `/clan create/join`; every duel earns war points for your clan
  and the clan leaderboard tracks the war.
- 🎰 **Gacha wishes** — `/pull` rolls **3** weighted-rarity cards and you **pick one** — and the faster you pick, the higher the card's Swiftness (under 0.5s = S).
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
- 🔄 **Flexible trading** — `/trade with:@user` opens a "build your offer,
  then confirm" session: either side adds any number of cards, Tickets,
  Stardust, Gems, unapplied frames, or banners via buttons/modals. Confirming
  is **two deliberate steps** to prevent accidental accepts: 🔒 **Lock** your
  offer, then ✅ **Approve** — and Approve stays disabled until *both* sides
  have locked, so you can't approve while still building. Any edit re-opens
  the offer and clears both approvals. The whole exchange runs as one atomic
  transaction (every item re-verified at the moment of execution, not when it
  was offered).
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
- ✅ **E2E test suite** — `npm run test:e2e` runs 195+ checks against an
  isolated database: minting, stats, economy math, race guards, minigame
  routing, morphs, sandbox/bans, cosmetics, the marketplace, the shared
  bot+web action libs (daily/repair/upgrade/burn/frames/dyes/banners/clans/
  web-trade/async-battle-challenges), and all five renderers.

## The card system

**Rarities (Mazoku-style):** ⚪ C → 🔵 R → 🟣 SR → 🟡 SSR → 🔴 UR, with pull
weights 60 / 28 / 8 / 3 / 1 (so SR-and-above is ~12% of pulls/drops).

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
| **Swiftness** | How fast you claimed the card — grabbed from a drop *or* picked from a wish: under 0.5s is S, then <2s A, <5s B, <15s C, else F |
| **Wellness** | S when healthy, F when injured — an injured card cannot battle |
| **Style** | Cosmetics — dye C, frame B, frame+dye A, premium frame+dye S (flat power bonus) |

**Durability:** every battle wears cards down (winner −8, loser −15). At 0 the
card is injured 🤕 and benched until repaired with `/repair` (5 Stardust per
point). Worn cards also fight below their peak, so maintenance matters.

The whole balance sheet lives in [src/lib/constants.ts](src/lib/constants.ts),
[src/lib/rarity.ts](src/lib/rarity.ts), and [src/lib/stats.ts](src/lib/stats.ts).

## The website

A clean, minimal companion site — same server as the admin panel
([src/web/server.ts](src/web/server.ts)), so it deploys as one container:

The site is now near-complete parity with the bot: **everything the bot can do
works in the browser except the things that need a live Discord channel** —
automatic activity drops, bought `/drop`s, and `/train` minigames stay
Discord-only. Everything else is playable on the web.

| Page | What it does |
| --- | --- |
| `/` | Home — live stats, invite link |
| `/guide` | An in-depth tutorial covering every system (currencies, rarities, conditions, the five stat grades, battles, training, morphs, frames/dyes, profiles/banners, clans/war seasons, trading, marketplace, sandbox) — numbers are pulled live from [src/lib/constants.ts](src/lib/constants.ts), so it can never drift out of sync with the actual game balance |
| `/me` | Your collection: currencies, rendered profile card, filterable card grid, frames/banners (equip), dyes, and **wishlist (add/remove)** — plus a one-click **daily claim** |
| `/wish` | Make real gacha pulls from the browser — the same race-safe `pullCard()` engine `/pull` uses in Discord, sandbox-aware |
| `/card/:code` | A card's full detail page: stats, grades, claim speed, mint date, complete **ownership & trade history**, and owner actions — **sell on the market, repair, upgrade, burn, apply/remove frames & dyes** |
| `/market` | The marketplace: browse listings, **buy**, and **cancel** your own — reuses the atomic `buyListing()`/`createListing()` engine |
| `/cosmetics` | Frame/banner/dye catalog with live samples — **buy frames & banners, roll dyes** |
| `/clan` | Clans: **found, join, or leave**, plus live war-season standings and the leaderboard |
| `/battle` | **Async battle challenges** — send one by Discord ID, the other player accepts whenever they're free (no live message needed); same `resolveBattle()` engine, rewards, and durability cost as Discord's `/battle` |
| `/trade` | Full flexible trade sessions in the browser — open with a player, both build offers (cards/currency/frames/banners), 🔒 lock, ✅ approve; same DB-backed session and atomic swap as `/trade` in Discord |
| `/leaderboard` | Top collectors, richest players (Stardust), most Tickets |
| `/ranked` | Ladder, season rewards, recent matches, and **play an instant ranked match** from the web (async ghost matchmaking — see below) |

Login is Discord OAuth (any account may sign in as a player; `/admin` is
further gated to `BOT_ADMINS`). Card and profile images are rendered on
demand by the same canvas renderer the bot uses, so the site and Discord
always show pixel-identical cards. Every state-changing form is protected by a
signed, session-bound **CSRF token** ([src/web/auth.ts](src/web/auth.ts)).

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

**Testing changes safely:** once a *second, separate* Discord Application
exists for testing (its own bot token + Client ID from the developer portal),
add `DISCORD_TOKEN_TESTER_1` / `DISCORD_CLIENT_ID_TESTER_1` (and optionally
`DISCORD_CLIENT_SECRET_TESTER_1`) to `.env`, then use `npm run dev:tester1` /
`npm run deploy:tester1` in place of the plain commands. This runs the exact
same code against the tester bot's own credentials — nothing about the main
bot changes until you're ready to switch back to `npm run dev` / `deploy`.

### 3. Make the website public (Fly.io)

Steps 1–2 get you a bot that only *you* can reach. To put the site
([/](README.md#the-website), `/guide`, `/me`, `/wish`) on a real URL anyone
can open, deploy the Docker image. Fly.io is the easiest hosted option — one
container runs the Discord bot and the website together.

1. Install `flyctl`: https://fly.io/docs/hands-on/install-flyctl/
2. Log in and create an app (pick your own unique name if this one is taken):
   ```powershell
   flyctl auth login
   flyctl apps create meliora-tcg-bot
   ```
3. Provision Postgres — **required**: the production Docker image always
   targets PostgreSQL (see [Administration](#administration)), it cannot use
   the dev SQLite file:
   ```powershell
   flyctl postgres create --name meliora-tcg-db
   flyctl postgres attach meliora-tcg-db -a meliora-tcg-bot   # wires DATABASE_URL automatically
   ```
4. Configure the remaining secrets (skip `DATABASE_URL` — step 3 set it):
   ```powershell
   flyctl secrets set DISCORD_TOKEN=your_token DISCORD_CLIENT_ID=your_client_id `
     DISCORD_CLIENT_SECRET=your_client_secret BOT_ADMINS=your_discord_id `
     PANEL_PUBLIC_URL=https://meliora-tcg-bot.fly.dev
   ```
5. Deploy:
   ```powershell
   flyctl deploy
   ```
6. **Register the redirect URI** — in the
   [developer portal](https://discord.com/developers/applications) → your
   app → **OAuth2** → **Redirects**, add
   `https://meliora-tcg-bot.fly.dev/auth/callback` (use your actual Fly URL;
   you can keep the `127.0.0.1` one registered too for local dev). Without
   this step, "Log in with Discord" on the live site will fail.
7. **Register slash commands globally** (once; `DEV_GUILD_ID` doesn't apply
   in prod, and global registration can take up to an hour to reach every
   server):
   ```powershell
   flyctl ssh console -C "node dist/deploy-commands.js"
   ```

The container's entrypoint ([docker-entrypoint.sh](docker-entrypoint.sh))
pushes the database schema and seeds the character roster automatically on
every boot, so first deploy needs no manual DB setup. If you ever change the
Prisma schema, re-run `flyctl deploy` and the next boot picks it up.

#### Alternative: Railway

Railway works just as well and some people find its dashboard friendlier than
the CLI-only Fly.io flow. **Note: Vercel does not work for this project** —
Vercel only runs short-lived serverless functions, and this bot needs one
process holding a persistent WebSocket connection to Discord's gateway 24/7,
which Vercel's execution model cannot provide at any tier.

1. Install the CLI and log in: https://docs.railway.com/guides/cli
   ```powershell
   railway login
   railway init
   ```
2. Add a PostgreSQL database from the Railway dashboard ("+ New" → Database →
   PostgreSQL) in the same project — it auto-populates a `DATABASE_URL`
   reference variable other services in the project can use.
3. Set the same secrets as the Fly.io steps above (dashboard → your service →
   **Variables**, or via CLI):
   ```powershell
   railway variables --set DISCORD_TOKEN=your_token --set DISCORD_CLIENT_ID=your_client_id `
     --set DISCORD_CLIENT_SECRET=your_client_secret --set BOT_ADMINS=your_discord_id `
     --set DATABASE_URL='${{Postgres.DATABASE_URL}}' --set PANEL_PUBLIC_URL=https://your-app.up.railway.app
   ```
4. Deploy — Railway auto-detects the [Dockerfile](Dockerfile):
   ```powershell
   railway up
   ```
5. Same two manual steps as Fly.io: register `https://your-app.up.railway.app/auth/callback`
   as an OAuth2 redirect in the developer portal, then run
   `railway run node dist/deploy-commands.js` once to register commands globally.

Railway assigns your public URL after the first deploy — update
`PANEL_PUBLIC_URL` to match once you know it, same caveat as Fly.io.

> Any other host works too (Render, a plain VPS, etc.) — just provide a
> PostgreSQL `DATABASE_URL` and the same secrets; the Docker image is portable.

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
| `/pull` | Wish (1 Ticket): roll 3 cards and pick one — pick fast for higher Swiftness |
| `/drop` | Spend 2 Tickets to summon an extra drop (buyer gets first pick) |
| `/burn <code>` | Destroy a card for Stardust (rarity × condition) |
| `/shop frames\|dyes` | Browse cosmetics |
| `/frame buy\|apply\|remove\|inventory` | Gem-bought frames, movable between your cards |
| `/dye apply\|remove` | Stardust-bought dyes, consumed on use |
| `/battle <opponent> <card>` | Challenge a duel — they accept and pick their card via a popup (or challenge asynchronously from [/battle](#the-website) on the web) |
| `/train <card>` | Level a card via a minigame — cost and difficulty rise per level |
| `/repair <code>` | Restore a worn/injured card to 100% durability |
| `/clan create\|join\|leave\|info\|leaderboard` | Clan management and war standings |
| `/collection [user]` | Browse a collection, 10 cards per page |
| `/cardinfo <code>` | Full provenance: claim info, origin, and ownership/trade history (k!ci-style) |
| `/view <code>` | Inspect a card: art, version, condition, grades, combat stats |
| `/trade with:@user` | Open a flexible trade offer (cards/currency/frames/banners), then both confirm |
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
    tradeSession.ts    flexible "build your offer" trading (DB-backed session)
    tradeValue.ts      heuristic point valuation for trade items (admin use only)
    altDetection.ts    alt-account flag heuristics from trade value flow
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
- **Stateless buttons.** Grabs, battles, and pagination encode all their
  state in the button's `customId`. Nothing is held in memory, so restarts
  and multi-shard deployments never orphan an interaction. `/trade` is the
  one deliberate exception — an offer can grow to many items, more than a
  100-char customId can hold — so its state lives in the `TradeSession`
  table instead; the customId only carries a short session id + action code.
- **Database-level race safety.** When 5 people click "grab" simultaneously,
  a conditional `UPDATE … WHERE claimedById IS NULL` guarantees exactly one
  winner. Same pattern protects `/pull` (can't spend the same balance twice)
  and every item in a `/trade` (each card/currency/frame/banner is
  re-verified as still available at the exact moment of execution — an
  offer accepted a minute ago can't execute against stale ownership).

## Administration

**Web admin panel** — set `DISCORD_CLIENT_SECRET` in `.env` and the bot serves
a panel at `http://127.0.0.1:3117` (shard 0 only; `PANEL_PORT`/`PANEL_HOST` to
change). Features: 🧪 **per-user sandbox** (flagged testers skip ALL cooldowns
— dailies, grabs, battles, drop rate — while everyone else plays normally),
💰 give/take any currency from any user, 🎁 mint any card to a user, remove
cards, the 🚫 **ban list** (banned users can't use any command or button),
🔄 a **trade history** browser (`/admin/trades` — every completed trade, both
sides' items, in one paginated log), and 🚩 **alt-account flags**
(`/admin/flags` — heuristic leads only, never proof) surfacing two patterns:
one account repeatedly giving another far more value than it gets back, and
several different accounts each showing that same lopsided pattern toward one
receiver (a possible farm feeding a "main"). Both are computed from
`TradeSession` value totals (see `src/lib/tradeValue.ts` for the point
formula and `src/lib/altDetection.ts` for the thresholds — all tunable in
`src/lib/constants.ts`). The panel binds to localhost — put a TLS reverse
proxy in front before exposing it publicly.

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
