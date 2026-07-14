// Player-facing site: home, guide, collection, and wishing from the browser.
import { Client } from 'discord.js';
import express, { Request, Response, Router } from 'express';
import { conditionInfo } from '../lib/condition';
import { GAME } from '../lib/constants';
import { bannerInfo, frameInfo } from '../lib/cosmetics';
import { ensureUser, prisma } from '../lib/db';
import { pullCard } from '../lib/gacha';
import { marginWord, playerMatchHistory } from '../lib/matchmaking';
import { morphLabel } from '../lib/morph';
import { isProvisional, rankFor } from '../lib/rank';
import { currentRankedSeason, describeBundle, parseSeasonSchedule } from '../lib/rankedSeason';
import { renderProfile } from '../lib/profileRender';
import { RARITIES, Rarity, rarityInfo } from '../lib/rarity';
import { renderCard } from '../lib/render';
import { computeStats } from '../lib/stats';
import { REASON_LABEL } from '../lib/cardHistory';
import { esc, playerPage, rarityColor, timeAgo, PageUser } from './layout';
import { playerId } from './auth';
import { guidePage } from './guide';

const CARDS_PER_PAGE = 24;

// Small render cache so collection browsing doesn't re-rasterize cards
const imageCache = new Map<string, Buffer>();
function cachePut(key: string, buffer: Buffer): Buffer {
  if (imageCache.size > 300) imageCache.delete(imageCache.keys().next().value as string);
  imageCache.set(key, buffer);
  return buffer;
}

async function pageUser(client: Client<true>, req: Request): Promise<PageUser | null> {
  const id = playerId(req);
  if (!id) return null;
  return { id, username: await resolveUsername(client, id) };
}

const usernameCache = new Map<string, string>();

async function resolveUsername(client: Client<true>, id: string): Promise<string> {
  const cached = usernameCache.get(id);
  if (cached) return cached;
  try {
    const user = client.users.cache.get(id) ?? (await client.users.fetch(id));
    usernameCache.set(id, user.username);
    return user.username;
  } catch {
    return id;
  }
}

const HISTORY_DISPLAY_LIMIT = 200;
const REASON_EMOJI: Record<string, string> = { pull: '🎰', grab: '🎯', trade: '🔄', admin_gift: '🎁' };

export function playerRouter(client: Client<true>): Router {
  const router = express.Router();

  // ---------- Home ----------
  router.get('/', async (req: Request, res: Response) => {
    const user = await pageUser(client, req);
    const [players, cards, clans] = await Promise.all([
      prisma.user.count(),
      prisma.card.count(),
      prisma.clan.count(),
    ]);
    const inviteUrl = `https://discord.com/oauth2/authorize?client_id=${client.application.id}&scope=bot+applications.commands&permissions=346112`;
    res.send(
      playerPage(
        'Home',
        `<div class="hero">
           <h1>Collect. Battle. Trade.</h1>
           <p>Meliora is an anime trading card game that lives in Discord — cards drop while your server
              chats, and every copy is unique: version numbers, conditions, levels, and rare 🌈 morphs.
              Manage your collection and wish right here on the web.</p>
           <p>
             <a class="btn big" href="/wish">✨ Make a Wish</a>&nbsp;
             <a class="btn big ghost" href="/guide">Read the Guide</a>
           </p>
           <p class="small muted"><a href="${inviteUrl}">Add Meliora to your Discord server →</a></p>
         </div>
         <div class="stat-row" style="justify-content:center">
           <div class="stat"><b>${cards.toLocaleString()}</b><span class="muted small">cards minted</span></div>
           <div class="stat"><b>${players.toLocaleString()}</b><span class="muted small">collectors</span></div>
           <div class="stat"><b>${clans.toLocaleString()}</b><span class="muted small">clans at war</span></div>
         </div>`,
        user,
      ),
    );
  });

  // ---------- Guide ----------
  router.get('/guide', async (req: Request, res: Response) => {
    res.send(playerPage('How to Play', guidePage(), await pageUser(client, req)));
  });

  // ---------- Ranked: public ladder + season ----------
  router.get('/ranked', async (req: Request, res: Response) => {
    const user = await pageUser(client, req);
    const [season, ladder, lastSeason] = await Promise.all([
      currentRankedSeason(),
      prisma.user.findMany({
        where: { rankedMatches: { gte: 1 } },
        orderBy: [{ mmr: 'desc' }, { rankedWins: 'desc' }],
        take: 25,
        select: { id: true, mmr: true, rankedWins: true, rankedLosses: true, rankedMatches: true },
      }),
      prisma.rankedSeason.findFirst({
        where: { finalized: true },
        orderBy: { number: 'desc' },
        include: { results: { orderBy: { rank: 'asc' }, take: 10 } },
      }),
    ]);

    // Public view: tier + record only — the MMR that orders this list stays hidden.
    const ladderRows = await Promise.all(
      ladder.map(async (u, i) => {
        const tier = rankFor(u.mmr);
        const name = await resolveUsername(client, u.id);
        return `<tr><td>#${i + 1}</td>
          <td><a href="/ranked/history/${esc(u.id)}">@${esc(name)}</a>${isProvisional(u.rankedMatches) ? ' <span class="muted small">(calibrating)</span>' : ''}</td>
          <td>${tier.emoji} ${tier.name}</td>
          <td>${u.rankedWins}W – ${u.rankedLosses}L</td></tr>`;
      }),
    );

    const schedule = season ? parseSeasonSchedule(season) : null;
    const rewardsPanel = schedule
      ? `<div class="panel"><h3 style="margin-top:0">🎁 ${esc(schedule.name)} rewards</h3>
         <p class="small muted">Paid automatically when the season ends. Placement bonuses stack on top of tier rewards. Play at least ${schedule.minMatches} ranked matches to qualify.</p>
         <table><tr><th>Final placement</th><th>Bonus</th></tr>
           ${[...schedule.placementRewards].sort((a, b) => a.upTo - b.upTo).map((p, i, arr) => `<tr><td>${i === 0 ? `Top ${p.upTo === 1 ? '1' : p.upTo}` : `Top ${p.upTo}`}${i > 0 ? ` (below ${arr[i - 1].upTo})` : ''}</td><td>${describeBundle(p)}</td></tr>`).join('')}
         </table>
         <table style="margin-top:10px"><tr><th>Final tier</th><th>Reward</th></tr>
           ${Object.entries(schedule.tierRewards).map(([t, r]) => `<tr><td>${esc(t)}</td><td>${describeBundle(r)}</td></tr>`).join('')}
         </table></div>`
      : '';

    const lastSeasonRows = lastSeason
      ? await Promise.all(
          lastSeason.results.map(async (r) => {
            const name = await resolveUsername(client, r.userId);
            const medal = r.rank === 1 ? '🥇' : r.rank === 2 ? '🥈' : r.rank === 3 ? '🥉' : `#${r.rank}`;
            return `<tr><td>${medal}</td><td><a href="/ranked/history/${esc(r.userId)}">@${esc(name)}</a></td><td>${esc(r.tier)}</td><td>${r.wins}W – ${r.losses}L</td></tr>`;
          }),
        )
      : [];

    res.send(
      playerPage(
        'Ranked',
        `<h1>🏟️ Ranked ladder</h1>
         ${
           season
             ? `<p class="muted"><b>${esc(season.name)}</b> — ends in ~${Math.max(1, Math.ceil((season.endsAt.getTime() - Date.now()) / 86_400_000))} day(s). Queue with <code>/ranked join</code> in Discord; matches are found automatically against similar ranks.</p>`
             : '<p class="muted">A new season is starting shortly.</p>'
         }
         ${ladderRows.length ? `<table><tr><th>#</th><th>Player</th><th>Tier</th><th>Record</th></tr>${ladderRows.join('')}</table>` : '<p class="muted">Nobody has played a ranked match yet this season — be the first with <code>/ranked join</code>!</p>'}
         ${rewardsPanel}
         ${lastSeason ? `<h2>🏆 ${esc(lastSeason.name)} — final standings</h2><table><tr><th></th><th>Player</th><th>Tier</th><th>Record</th></tr>${lastSeasonRows.join('')}</table>` : ''}`,
        user,
      ),
    );
  });

  // ---------- Ranked: public compact per-player history ----------
  router.get('/ranked/history/:id', async (req: Request, res: Response) => {
    const user = await pageUser(client, req);
    const id = String(req.params.id);
    if (!/^\d{15,21}$/.test(id)) {
      res.redirect('/ranked');
      return;
    }
    const [name, dbUser, rows] = await Promise.all([
      resolveUsername(client, id),
      ensureUser(id),
      playerMatchHistory(id, 25),
    ]);
    const tier = rankFor(dbUser.mmr);

    const historyRows = await Promise.all(
      rows.map(async (r) => {
        const oppName = await resolveUsername(client, r.opponentId);
        const oppTier = rankFor(r.oppMmr);
        return `<tr><td>${r.won ? '✅ Win' : '❌ Loss'}</td>
          <td><a href="/ranked/history/${esc(r.opponentId)}">@${esc(oppName)}</a> <span class="muted small">${oppTier.emoji} ${oppTier.name}</span></td>
          <td>${marginWord(r.marginPct)}</td>
          <td class="small muted" title="${r.createdAt.toISOString()}">${timeAgo(r.createdAt)}</td></tr>`;
      }),
    );

    res.send(
      playerPage(
        `Ranked — @${name}`,
        `<p class="small"><a href="/ranked">← Ranked ladder</a></p>
         <h1>${tier.emoji} @${esc(name)} — ${tier.name}${isProvisional(dbUser.rankedMatches) ? ' <span class="muted small">(calibrating)</span>' : ''}</h1>
         <div class="stat-row">
           <div class="stat"><b>${dbUser.rankedWins}W – ${dbUser.rankedLosses}L</b><span class="muted small">this season</span></div>
           <div class="stat"><b>${rankFor(dbUser.peakMmr).emoji} ${rankFor(dbUser.peakMmr).name}</b><span class="muted small">peak</span></div>
         </div>
         <h2>Recent matches</h2>
         ${historyRows.length ? `<table><tr><th>Result</th><th>Opponent</th><th>How it went</th><th>When</th></tr>${historyRows.join('')}</table>` : '<p class="muted">No ranked matches yet.</p>'}`,
        user,
      ),
    );
  });

  // ---------- Collection / inventory ----------
  router.get('/me', async (req: Request, res: Response) => {
    const user = await pageUser(client, req);
    if (!user) {
      res.send(
        playerPage(
          'Collection',
          `<div class="hero"><h1>Your collection</h1>
           <p>Sign in with Discord to see your cards, frames, banners, and currencies.</p>
           <a class="btn big" href="/auth/discord?next=/me">Sign in with Discord</a></div>`,
          null,
        ),
      );
      return;
    }

    const dbUser = await ensureUser(user.id);
    const page = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1);
    const [total, cards, frames, banners, wishlist, membership] = await Promise.all([
      prisma.card.count({ where: { ownerId: user.id } }),
      prisma.card.findMany({
        where: { ownerId: user.id },
        include: { definition: true },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * CARDS_PER_PAGE,
        take: CARDS_PER_PAGE,
      }),
      prisma.userFrame.findMany({ where: { userId: user.id }, include: { card: { include: { definition: true } } } }),
      prisma.userBanner.findMany({ where: { userId: user.id } }),
      prisma.wishlist.findMany({ where: { userId: user.id }, include: { definition: true } }),
      prisma.clanMember.findUnique({ where: { userId: user.id }, include: { clan: true } }),
    ]);
    const totalPages = Math.max(1, Math.ceil(total / CARDS_PER_PAGE));

    const cardTiles = cards
      .map((card) => {
        const cond = conditionInfo(card.condition);
        const badges = `${card.morph ? ' 🌈' : ''}${card.durability <= 0 ? ' 🤕' : ''}${card.sandboxed ? ' 🧪' : ''}`;
        return `<a class="mini" style="--rar:${rarityColor(card.definition.rarity)}" href="/card/${card.code}">
          <span class="chip">${rarityInfo(card.definition.rarity).short}</span>
          <span class="name"> ${esc(card.definition.name)}${badges}</span>
          <div class="meta">${esc(card.definition.series)}</div>
          <div class="meta">v${card.printNumber} · ${cond.stars}${card.level > 1 ? ` · Lv${card.level}` : ''} · <code>${card.code}</code></div>
        </a>`;
      })
      .join('');

    const pager =
      totalPages > 1
        ? `<div class="pager">
            ${page > 1 ? `<a class="btn ghost" href="/me?page=${page - 1}">← Prev</a>` : ''}
            <span class="muted small">Page ${page} / ${totalPages}</span>
            ${page < totalPages ? `<a class="btn ghost" href="/me?page=${page + 1}">Next →</a>` : ''}
          </div>`
        : '';

    const frameRows = frames
      .map((item) => {
        const def = frameInfo(item.frameSlug);
        const where = item.card
          ? `on <a href="/card/${item.card.code}">${esc(item.card.definition.name)} <code>${item.card.code}</code></a>`
          : '<span class="muted">in inventory</span>';
        return `<tr><td>${esc(def?.name ?? item.frameSlug)}${def?.premium ? ' ⭐' : ''}</td><td>${where}</td></tr>`;
      })
      .join('');

    const bannerRows = banners
      .map((b) => {
        const def = bannerInfo(b.bannerSlug);
        const equipped = dbUser.bannerSlug === b.bannerSlug ? ' ✅ equipped' : '';
        return `<tr><td>${esc(def?.name ?? b.bannerSlug)}</td><td>${equipped || '<span class="muted">owned</span>'}</td></tr>`;
      })
      .join('');

    res.send(
      playerPage(
        'Collection',
        `<h1>@${esc(user.username)}</h1>
         ${dbUser.sandboxActive ? '<div class="callout">🧪 You are in <b>sandbox mode</b> — gains here are isolated and wiped on <code>/sandbox off</code>.</div>' : ''}
         <p><img class="cardimg" src="/img/profile/${user.id}.png?t=${Date.now()}" alt="profile card" width="700"></p>
         <div class="stat-row">
           <div class="stat"><b>🎟️ ${dbUser.tickets.toLocaleString()}</b><span class="muted small">${GAME.ticketName}</span></div>
           <div class="stat"><b>✨ ${dbUser.balance.toLocaleString()}</b><span class="muted small">${GAME.dustName}</span></div>
           <div class="stat"><b>💎 ${dbUser.gems.toLocaleString()}</b><span class="muted small">${GAME.gemName}</span></div>
           <div class="stat"><b>🎴 ${total.toLocaleString()}</b><span class="muted small">cards</span></div>
           ${membership ? `<div class="stat"><b>🏯 ${esc(membership.clan.name)}</b><span class="muted small">${membership.points} war pts contributed</span></div>` : ''}
         </div>

         <h2>Cards</h2>
         ${total === 0 ? '<p class="muted">No cards yet — grab a drop in Discord or <a href="/wish">make a wish</a>!</p>' : `<div class="grid">${cardTiles}</div>${pager}`}

         <h2>Frames (${frames.length})</h2>
         ${frames.length ? `<table><tr><th>Frame</th><th>Location</th></tr>${frameRows}</table>` : '<p class="muted">None yet — browse <code>/shop frames</code> in Discord.</p>'}

         <h2>Banners (${banners.length})</h2>
         ${banners.length ? `<table><tr><th>Banner</th><th>Status</th></tr>${bannerRows}</table>` : '<p class="muted">None yet — browse <code>/shop banners</code> in Discord.</p>'}

         <h2>Wishlist (${wishlist.length}/${GAME.wishlistMax})</h2>
         ${
           wishlist.length
             ? `<p>${wishlist.map((w) => `<span class="chip" style="--rar:${rarityColor(w.definition.rarity)}">${esc(w.definition.name)}</span>`).join(' ')}</p>`
             : '<p class="muted">Track characters with <code>/wishlist add</code> to get pinged when they drop.</p>'
         }`,
        user,
      ),
    );
  });

  // ---------- Card detail ----------
  router.get('/card/:code', async (req: Request, res: Response) => {
    const user = await pageUser(client, req);
    const code = String(req.params.code).toUpperCase();
    const card = await prisma.card.findUnique({ where: { code }, include: { definition: true, frame: true, dye: true } });
    if (!card) {
      res.status(404).send(playerPage('Not found', '<h1>Card not found</h1><p class="muted">That code does not exist.</p>', user));
      return;
    }
    const stats = computeStats({ ...card, frameSlug: card.frame?.frameSlug ?? null, hasDye: Boolean(card.dye) });
    const cond = conditionInfo(card.condition);
    const info = rarityInfo(card.definition.rarity);

    const [historyCount, events, ownerName] = await Promise.all([
      prisma.cardEvent.count({ where: { cardId: card.id } }),
      prisma.cardEvent.findMany({
        where: { cardId: card.id },
        orderBy: { createdAt: 'desc' },
        take: HISTORY_DISPLAY_LIMIT,
      }),
      card.ownerId ? resolveUsername(client, card.ownerId) : Promise.resolve(null),
    ]);
    const originEvent = events.length > 0 ? events[events.length - 1] : null; // oldest fetched
    // If history was truncated, the fetched batch's oldest row isn't the true
    // origin — fetch it directly so "Claimed" info is never wrong.
    const trueOrigin =
      historyCount > HISTORY_DISPLAY_LIMIT
        ? await prisma.cardEvent.findFirst({ where: { cardId: card.id }, orderBy: { createdAt: 'asc' } })
        : originEvent;

    const claimedLine =
      trueOrigin?.reason === 'grab' && card.claimMs !== null
        ? `${(card.claimMs / 1000).toFixed(1)}s after drop`
        : trueOrigin
          ? REASON_LABEL[trueOrigin.reason as keyof typeof REASON_LABEL] ?? trueOrigin.reason
          : '<span class="muted">predates history tracking</span>';

    const historyRows = await Promise.all(
      events.map(async (e) => {
        const toName = await resolveUsername(client, e.toUserId);
        const fromName = e.fromUserId ? await resolveUsername(client, e.fromUserId) : null;
        const label = REASON_LABEL[e.reason as keyof typeof REASON_LABEL] ?? e.reason;
        const path = fromName ? `@${esc(fromName)} → @${esc(toName)}` : `→ @${esc(toName)} <span class="muted">(new card)</span>`;
        return `<tr><td>${REASON_EMOJI[e.reason] ?? '❔'} ${esc(label)}</td><td>${path}</td>
                <td class="small muted" title="${e.createdAt.toISOString()}">${timeAgo(e.createdAt)}</td></tr>`;
      }),
    );
    const tradeCount = events.filter((e) => e.reason === 'trade').length;

    res.send(
      playerPage(
        card.definition.name,
        `<h1>${esc(card.definition.name)} <span class="chip" style="--rar:${rarityColor(card.definition.rarity)}">${info.short}</span></h1>
         <p class="muted">${esc(card.definition.series)} · code <code>${card.code}</code></p>
         <p><img class="cardimg" src="/img/card/${card.code}.png" alt="card" width="340"></p>
         ${card.morph ? `<div class="callout">🌈 <b>Morph!</b> ${esc(morphLabel(card.morph))} — a rare permanent color variant.</div>` : ''}
         <table>
           <tr><th>Version</th><td>v${card.printNumber} of ${card.definition.totalPrints}</td></tr>
           <tr><th>Condition</th><td>${cond.stars} ${cond.label}</td></tr>
           <tr><th>Level</th><td>${card.level} / ${GAME.maxCardLevel}</td></tr>
           <tr><th>Grades</th><td>Vanity ${stats.vanity} · Purity ${stats.purity} · Swiftness ${stats.swiftness} · Wellness ${stats.wellness} · Style ${stats.style}</td></tr>
           <tr><th>Combat</th><td>Power ${stats.power} · ⚔️ ${stats.atk} ATK · ❤️ ${stats.hp} HP · 💨 ${stats.spd} SPD</td></tr>
           <tr><th>Durability</th><td>${card.durability}%${stats.injured ? ' — 🤕 injured' : ''}</td></tr>
           <tr><th>Owner</th><td>${card.ownerId ? `@${esc(ownerName ?? card.ownerId)}` : '<span class="muted">unowned</span>'}</td></tr>
           <tr><th>Minted</th><td title="${card.createdAt.toISOString()}">${timeAgo(card.createdAt)}</td></tr>
           <tr><th>Claimed</th><td>${claimedLine}</td></tr>
         </table>

         <h2>📜 Ownership &amp; trade history (${historyCount} event${historyCount === 1 ? '' : 's'}, ${tradeCount} trade${tradeCount === 1 ? '' : 's'} shown)</h2>
         ${
           historyRows.length > 0
             ? `<table><tr><th>Event</th><th>Transfer</th><th>When</th></tr>${historyRows.join('')}</table>
                ${historyCount > HISTORY_DISPLAY_LIMIT ? `<p class="small muted">Showing the most recent ${HISTORY_DISPLAY_LIMIT} of ${historyCount} events.</p>` : ''}`
             : '<p class="muted">No history recorded — this card predates history tracking.</p>'
         }`,
        user,
      ),
    );
  });

  // ---------- Wishing ----------
  router.get('/wish', async (req: Request, res: Response) => {
    const user = await pageUser(client, req);
    if (!user) {
      res.send(
        playerPage(
          'Wish',
          `<div class="hero"><h1>✨ Wish</h1><p>Sign in with Discord to spend your ${GAME.ticketName} on gacha wishes.</p>
           <a class="btn big" href="/auth/discord?next=/wish">Sign in with Discord</a></div>`,
          null,
        ),
      );
      return;
    }
    const dbUser = await ensureUser(user.id);

    let result = '';
    const justCode = typeof req.query.just === 'string' ? req.query.just.toUpperCase() : null;
    if (justCode) {
      const card = await prisma.card.findUnique({ where: { code: justCode }, include: { definition: true } });
      if (card && card.ownerId === user.id) {
        const info = rarityInfo(card.definition.rarity);
        const cond = conditionInfo(card.condition);
        result = `<div class="panel" style="text-align:center">
          <h2 style="border:0;margin-top:0">${esc(card.definition.name)} <span class="chip" style="--rar:${rarityColor(card.definition.rarity)}">${info.short}</span></h2>
          ${card.morph ? `<div class="callout">🌈 <b>MORPH!</b> ${esc(morphLabel(card.morph))} — an ultra-rare variant!</div>` : ''}
          <img class="cardimg" src="/img/card/${card.code}.png" alt="pulled card" width="300">
          <p class="muted">v${card.printNumber} · ${cond.stars} ${cond.label} · <a href="/card/${card.code}">details</a></p>
        </div>`;
      }
    }
    if (req.query.error === 'tickets') {
      result = `<div class="callout error">Not enough ${GAME.ticketName} — claim <code>/daily</code> in Discord (+${GAME.dailyTickets} 🎟️) or win battles!</div>`;
    }

    res.send(
      playerPage(
        'Wish',
        `<div style="text-align:center; padding-top: 24px">
           <h1>✨ Make a Wish</h1>
           <p class="muted">1 wish costs ${GAME.pullCostTickets} 🎟️ — you have <b>${dbUser.tickets.toLocaleString()} ${GAME.ticketName}</b>${dbUser.sandboxActive ? ' <span class="chip" style="--rar:#9b59b6">🧪 sandbox</span>' : ''}</p>
           <form method="post" action="/wish"><button class="btn big" type="submit">✨ Wish (${GAME.pullCostTickets} 🎟️)</button></form>
         </div>
         ${result}
         <p class="small muted" style="text-align:center">Rates: ${(Object.keys(RARITIES) as Rarity[]).map((k) => `${RARITIES[k].short} ${RARITIES[k].weight}%`).join(' · ')} — same engine as /pull in Discord.</p>`,
        user,
      ),
    );
  });

  router.post('/wish', async (req: Request, res: Response) => {
    const id = playerId(req);
    if (!id) {
      res.redirect('/auth/discord?next=/wish');
      return;
    }
    const result = await pullCard(id);
    res.redirect(result.ok ? `/wish?just=${result.card.code}` : '/wish?error=tickets');
  });

  // ---------- Rendered images ----------
  router.get('/img/card/:code.png', async (req: Request, res: Response) => {
    const code = String(req.params.code).toUpperCase();
    const card = await prisma.card.findUnique({ where: { code }, include: { definition: true, frame: true, dye: true } });
    if (!card) {
      res.status(404).end();
      return;
    }
    const key = [code, card.condition, card.level, card.dye?.id ?? '', card.frame?.frameSlug, card.morph].join('|');
    let buffer = imageCache.get(key);
    if (!buffer) {
      buffer = cachePut(
        key,
        await renderCard({
          ...card.definition,
          printNumber: card.printNumber,
          condition: card.condition,
          level: card.level,
          frameSlug: card.frame?.frameSlug ?? null,
          dye: card.dye,
          morph: card.morph,
        }),
      );
    }
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.end(buffer);
  });

  router.get('/img/profile/:id.png', async (req: Request, res: Response) => {
    const id = String(req.params.id);
    if (!/^\d{15,21}$/.test(id)) {
      res.status(400).end();
      return;
    }
    const dbUser = await ensureUser(id);
    const [cardCount, cards, membership] = await Promise.all([
      prisma.card.count({ where: { ownerId: id } }),
      prisma.card.findMany({ where: { ownerId: id }, include: { definition: true, frame: true, dye: true }, take: 250 }),
      prisma.clanMember.findUnique({ where: { userId: id }, include: { clan: true } }),
    ]);
    const rank: Record<string, number> = { c: 0, r: 1, sr: 2, ssr: 3, ur: 4 };
    const showcase = cards.sort(
      (a, b) => (rank[b.definition.rarity] ?? 0) - (rank[a.definition.rarity] ?? 0) || a.printNumber - b.printNumber,
    )[0];
    let username = id;
    let avatarUrl = '';
    try {
      const discordUser = client.users.cache.get(id) ?? (await client.users.fetch(id));
      username = discordUser.username;
      avatarUrl = discordUser.displayAvatarURL({ extension: 'png', size: 256 });
    } catch {
      // fall back to initial-based avatar in the renderer
    }
    const buffer = await renderProfile({
      userId: id,
      username,
      avatarUrl,
      bannerSlug: dbUser.bannerSlug,
      tickets: dbUser.tickets,
      dust: dbUser.balance,
      gems: dbUser.gems,
      cardCount,
      clanName: membership?.clan.name ?? null,
      showcase: showcase
        ? {
            ...showcase.definition,
            printNumber: showcase.printNumber,
            condition: showcase.condition,
            level: showcase.level,
            frameSlug: showcase.frame?.frameSlug ?? null,
            dye: showcase.dye,
            morph: showcase.morph,
          }
        : null,
    });
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'no-store');
    res.end(buffer);
  });

  return router;
}
