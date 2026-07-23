// Player-facing site: home, guide, collection, and wishing from the browser.
import { Client } from 'discord.js';
import express, { Request, Response, Router } from 'express';
import { conditionInfo } from '../lib/condition';
import { GAME } from '../lib/constants';
import { allBanners, allFrames, bannerInfo, frameInfo } from '../lib/cosmetics';
import { ensureUser, prisma } from '../lib/db';
import { ALL_DYE_PATTERNS, dyeLabel } from '../lib/dyeGen';
import { renderDyeSwatch } from '../lib/dyeSwatch';
import { pullCard } from '../lib/gacha';
import { browseListings, marketCurrencyLabel } from '../lib/market';
import { joinQueue, leaveQueue, marginWord, playerMatchHistory, queueOverview } from '../lib/matchmaking';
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
import { cardOrderBy, cardWhere, describeFilter, parseFilterQuery } from './meFilter';

const CARDS_PER_PAGE = 24;
// Dyes accumulate (buy + "Buy another"); cap the /me grid so a hoarder's page
// isn't a 1000-row triple-join firing 1000 swatch renders that flush the cache.
const DYES_SHOWN = 60;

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
    // Negative-cache the miss (deleted account, etc.) so a single unresolvable
    // id in the recent-matches list doesn't re-hit Discord REST on every poll.
    usernameCache.set(id, id);
    return id;
  }
}

// Recent-matches list needs only these columns — never the multi-KB detailJson
// battle-log blob, which the poll path would otherwise pull 20× every 10s.
const RECENT_MATCH_SELECT = {
  id: true,
  aId: true,
  bId: true,
  winnerId: true,
  marginPct: true,
  createdAt: true,
} as const;

const HISTORY_DISPLAY_LIMIT = 200;
const REASON_EMOJI: Record<string, string> = { pull: '🎰', grab: '🎯', trade: '🔄', admin_gift: '🎁', market: '🏪' };

/** Strip Discord markdown from bot replies before showing them as web text. */
function deMarkdown(s: string): string {
  return s.replace(/\*\*|`/g, '');
}

/** Escape, then re-apply **bold** as <b> — for battle-log lines on the web. */
function mdLine(s: string): string {
  return esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
}

/** Shape of RankedMatch.detailJson (written at resolve time in lib/matchmaking.ts). */
interface MatchDetail {
  log: string[];
  a: { code: string; name: string; printNumber: number; level: number };
  b: { code: string; name: string; printNumber: number; level: number };
  aHpLeft: number;
  bHpLeft: number;
  aHpMax: number;
  bHpMax: number;
}

function parseMatchDetail(raw: string | null): MatchDetail | null {
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as MatchDetail;
    return Array.isArray(d.log) && d.a && d.b ? d : null;
  } catch {
    return null;
  }
}

// Vanilla-JS poller for /ranked: refreshes queue size, your status, and the
// recent-matches table every 10s. The server-rendered content is the no-JS
// fallback; this only patches it in place.
const RANKED_POLL_SCRIPT = `
function agoWord(s){if(s<60)return s+'s ago';var m=Math.floor(s/60);if(m<60)return m+'m ago';var h=Math.floor(m/60);if(h<24)return h+'h ago';return Math.floor(h/24)+'d ago';}
function rankedRefresh(){
  fetch('/api/ranked/state').then(function(r){return r.json();}).then(function(st){
    var size=document.getElementById('q-size');if(size)size.textContent=st.queueSize;
    var you=document.getElementById('q-you');
    if(you&&st.you)you.textContent=st.you.inQueue?('In queue for '+st.you.waitSec+'s'):'Not in queue';
    var tb=document.getElementById('recent-body');
    if(tb&&st.recent&&st.recent.length){
      tb.textContent='';
      st.recent.forEach(function(m){
        var tr=document.createElement('tr');
        [0,1,2,3].forEach(function(i){
          var td=document.createElement('td');
          if(i===0){var a=document.createElement('a');a.href='/ranked/match/'+m.id;a.textContent='@'+m.aName+' vs @'+m.bName;td.appendChild(a);}
          else if(i===1)td.textContent='\\uD83C\\uDFC6 @'+m.winnerName;
          else if(i===2)td.textContent=m.margin;
          else{td.textContent=agoWord(m.agoSec);td.className='small muted';}
          tr.appendChild(td);
        });
        tb.appendChild(tr);
      });
    }
  }).catch(function(){});
}
setInterval(rankedRefresh,10000);
`;

// Progressive enhancement for the /me filter bar: selects auto-submit, and the
// text box instantly narrows the already-loaded tiles by data-name/data-series
// (submit the form for a full server-side search across all pages).
const ME_FILTER_SCRIPT = `
var form=document.getElementById('filter-form');
if(form){
  Array.prototype.forEach.call(form.querySelectorAll('select'),function(s){
    s.addEventListener('change',function(){form.submit();});
  });
  var q=document.getElementById('filter-q');
  if(q)q.addEventListener('input',function(){
    var needle=q.value.toLowerCase();
    Array.prototype.forEach.call(document.querySelectorAll('#card-grid .mini'),function(t){
      var hay=((t.getAttribute('data-name')||'')+' '+(t.getAttribute('data-series')||'')).toLowerCase();
      t.style.display=hay.indexOf(needle)===-1?'none':'';
    });
  });
}
`;

// Instant client-side filtering for the /cosmetics catalog — narrows frames
// (by name + premium) and banners (by name). Zero-JS fallback = full catalog.
const COSMETICS_FILTER_SCRIPT = `
var q=document.getElementById('cos-q');
var prem=document.getElementById('cos-prem');
function cosApply(){
  var needle=q?q.value.toLowerCase():'';
  var premOnly=prem&&prem.checked;
  Array.prototype.forEach.call(document.querySelectorAll('.cos-frame'),function(el){
    var name=el.getAttribute('data-name')||'';
    var ok=name.indexOf(needle)!==-1&&(!premOnly||el.getAttribute('data-premium')==='1');
    el.style.display=ok?'':'none';
  });
  Array.prototype.forEach.call(document.querySelectorAll('.cos-banner'),function(el){
    var name=el.getAttribute('data-name')||'';
    el.style.display=name.indexOf(needle)===-1?'none':'';
  });
}
if(q)q.addEventListener('input',cosApply);
if(prem)prem.addEventListener('change',cosApply);
`;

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

  // ---------- Marketplace (public browse) ----------
  router.get('/market', async (req: Request, res: Response) => {
    const user = await pageUser(client, req);
    const page = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1);
    const rarity = typeof req.query.rarity === 'string' && req.query.rarity ? req.query.rarity : undefined;
    const currency = req.query.currency === 'tickets' || req.query.currency === 'balance' ? req.query.currency : undefined;
    const { rows, total } = await browseListings({ rarity, currency }, page, 24);
    const totalPages = Math.max(1, Math.ceil(total / 24));

    const tiles = rows
      .map((l) => {
        const badges = `${l.card.morph ? ' 🌈' : ''}${l.card.dye ? ' 🎨' : ''}`;
        return `<a class="mini" style="--rar:${rarityColor(l.card.definition.rarity)}" href="/card/${l.card.code}">
          <span class="chip">${rarityInfo(l.card.definition.rarity).short}</span>
          <span class="name"> ${esc(l.card.definition.name)}${badges}</span>
          <div class="meta">${esc(l.card.definition.series)}</div>
          <div class="meta">v${l.card.printNumber} · <code>${l.card.code}</code></div>
          <div class="meta"><b>${l.price.toLocaleString()} ${esc(marketCurrencyLabel(l.currency))}</b></div>
          <div class="meta muted">buy in Discord: <code>/market buy id:${l.id}</code></div>
        </a>`;
      })
      .join('');

    const rarityTab = (val: string, label: string) =>
      `<a href="/market?rarity=${val}${currency ? `&currency=${currency}` : ''}" class="${rarity === val ? '' : 'ghost'}" style="text-decoration:none">${label}</a>`;
    const curTab = (val: string, label: string) =>
      `<a href="/market?currency=${val}${rarity ? `&rarity=${rarity}` : ''}" class="${currency === val ? '' : 'ghost'}" style="text-decoration:none">${label}</a>`;

    const pager =
      totalPages > 1
        ? `<div class="pager">
            ${page > 1 ? `<a class="btn ghost" href="/market?page=${page - 1}${rarity ? `&rarity=${rarity}` : ''}${currency ? `&currency=${currency}` : ''}">← Prev</a>` : ''}
            <span class="muted small">Page ${page} / ${totalPages}</span>
            ${page < totalPages ? `<a class="btn ghost" href="/market?page=${page + 1}${rarity ? `&rarity=${rarity}` : ''}${currency ? `&currency=${currency}` : ''}">Next →</a>` : ''}
          </div>`
        : '';

    res.send(
      playerPage(
        'Marketplace',
        `<h1>🏪 Marketplace</h1>
         <p class="muted">Cards listed for a fixed price. Browse here; buy in Discord with <code>/market buy id:&lt;id&gt;</code>, or list your own with <code>/market sell</code>.</p>
         <div class="toc">
           <a href="/market" class="${!rarity ? '' : 'ghost'}" style="text-decoration:none">All rarities</a>
           ${rarityTab('c', 'C')} ${rarityTab('r', 'R')} ${rarityTab('sr', 'SR')} ${rarityTab('ssr', 'SSR')} ${rarityTab('ur', 'UR')}
           &nbsp;·&nbsp; ${curTab('tickets', GAME.ticketName)} ${curTab('balance', GAME.dustName)}
         </div>
         ${total === 0 ? '<p class="muted">No listings match. Check back later, or be the first to sell with <code>/market sell</code>.</p>' : `<p class="muted small">${total.toLocaleString()} listing${total === 1 ? '' : 's'}</p><div class="grid">${tiles}</div>${pager}`}`,
        user,
      ),
    );
  });

  // ---------- Cosmetics catalog (public) ----------
  router.get('/cosmetics', async (req: Request, res: Response) => {
    const user = await pageUser(client, req);

    const frameCards = allFrames()
      .map(
        (f) => `<div class="panel cos-frame" data-name="${esc(f.name.toLowerCase())}" data-premium="${f.premium ? '1' : '0'}" style="text-align:center">
          <img src="/img/frame/${esc(f.slug)}.png" alt="${esc(f.name)}" width="170" style="border-radius:10px">
          <h3 style="margin:8px 0 2px">${esc(f.name)}${f.premium ? ' <span class="chip" style="--rar:#f1c40f">⭐ premium</span>' : ''}</h3>
          <p class="small muted" style="margin:4px 0">${esc(f.description)}</p>
          <p style="margin:4px 0"><b>💎 ${f.priceGems}</b> <span class="muted small">${GAME.gemName}</span></p>
        </div>`,
      )
      .join('');

    const bannerCards = allBanners()
      .map(
        (b) => `<div class="panel cos-banner" data-name="${esc(b.name.toLowerCase())}" style="padding:0;overflow:hidden">
          <div style="height:84px;background:linear-gradient(100deg, ${esc(b.colors[0])}, ${esc(b.colors[1])})"></div>
          <div style="padding:12px 16px"><b>${esc(b.name)}</b><span class="muted small" style="float:right">💎 ${b.priceGems}</span></div>
        </div>`,
      )
      .join('');

    const dyeSamples = ALL_DYE_PATTERNS
      .map(
        (p) => `<div style="text-align:center">
          <img src="/img/dye-sample/${p}.png" alt="${p} dye" width="110">
          <div class="small muted">${p}${p === 'mystic' ? ' ✦' : ''}</div>
        </div>`,
      )
      .join('');

    res.send(
      playerPage(
        'Cosmetics',
        `<h1>🎨 Cosmetics</h1>
         <p class="muted">Frames, banners, and dyes — bought with 💎 ${GAME.gemName} in Discord (<code>/shop</code>, <code>/dye buy</code>). Frames and dyes raise a card's <b>Style</b> grade.</p>

         <div class="panel" style="display:flex;gap:14px;flex-wrap:wrap;align-items:center">
           <input id="cos-q" type="search" placeholder="Filter frames & banners by name…" style="flex:1;min-width:200px;padding:9px 12px;border:1px solid #d6d9e0;border-radius:10px">
           <label class="small muted" style="display:flex;gap:6px;align-items:center;cursor:pointer"><input id="cos-prem" type="checkbox"> ⭐ premium frames only</label>
         </div>

         <h2>🖼️ Frames (${allFrames().length})</h2>
         <p class="muted small">Applied to one card at a time; ⭐ premium frames unlock the S Style grade when combined with a dye. Buy in <code>/shop frames</code>.</p>
         <div class="grid" id="cos-frames">${frameCards}</div>

         <h2>🏞️ Banners (${allBanners().length})</h2>
         <p class="muted small">Your profile-card backdrop — equip one at a time. Buy in <code>/shop banners</code>.</p>
         <div class="grid" id="cos-banners">${bannerCards}</div>

         <h2>🧪 Dyes</h2>
         <div class="panel">
           <p>Dyes are <b>rolled, not picked</b> — Karuta-style. <code>/dye buy</code> costs <b>💎 ${GAME.dyeCostGems}</b> and rolls a brand-new, one-of-a-kind dye: a random color, a random pattern, and a whimsical name. No two dyes are alike.</p>
           <p>There's a <b>1 in ${Math.round(1 / GAME.mysticDyeChance)}</b> chance the roll comes up <b>✦ Mystic</b> — a holographic shimmer pattern with vivid colors, the rarest cosmetic in the game.</p>
           <p class="small muted">An applied dye travels <i>with</i> its card when traded. One pattern of each kind, sampled below — every real roll gets its own unique color and splash shape.</p>
           <div style="display:flex;gap:10px;flex-wrap:wrap;justify-content:center">${dyeSamples}</div>
         </div>`,
        user,
        COSMETICS_FILTER_SCRIPT,
      ),
    );
  });

  // ---------- Ranked: public ladder + season + live queue ----------
  router.get('/ranked', async (req: Request, res: Response) => {
    const user = await pageUser(client, req);
    const [season, ladder, lastSeason, overview, recentMatches, myEntry, myCards] = await Promise.all([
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
      queueOverview(),
      prisma.rankedMatch.findMany({ orderBy: { createdAt: 'desc' }, take: 20, select: RECENT_MATCH_SELECT }),
      user ? prisma.rankedQueue.findUnique({ where: { userId: user.id } }) : Promise.resolve(null),
      user
        ? prisma.card.findMany({
            // Only the join-form <select>; level/rarity proxy power, so the
            // strongest handful is enough — no need to load a 400-card roster
            // (and a 400-option dropdown) on every ladder glance.
            where: { ownerId: user.id, sandboxed: false, durability: { gt: 0 } },
            include: { definition: true },
            orderBy: [{ level: 'desc' }, { createdAt: 'desc' }],
            take: 50,
          })
        : Promise.resolve([]),
    ]);

    // Live queue panel — the poller (RANKED_POLL_SCRIPT) keeps it fresh.
    const flash = typeof req.query.msg === 'string' ? req.query.msg.slice(0, 300) : null;
    const myStatus = myEntry
      ? `In queue for ${Math.max(0, Math.round((Date.now() - myEntry.joinedAt.getTime()) / 1000))}s`
      : 'Not in queue';
    // Join form: eligible cards sorted strongest first (same power stat the
    // ranked engine fights with).
    const eligible = myCards
      .map((c) => ({
        card: c,
        power: computeStats({ ...c, frameSlug: null, hasDye: false }).power,
      }))
      .sort((x, y) => y.power - x.power);
    const joinForm = user
      ? eligible.length > 0
        ? `<form method="post" action="/ranked/queue" style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-top:10px">
             <select name="code" style="padding:9px 12px;border:1px solid #d6d9e0;border-radius:10px;max-width:100%">
               ${eligible
                 .map(
                   ({ card, power }) =>
                     `<option value="${card.code}"${myEntry?.cardId === card.id ? ' selected' : ''}>${esc(card.definition.name)} v${card.printNumber}${card.level > 1 ? ` Lv${card.level}` : ''} · Power ${power} · ${card.code}</option>`,
                 )
                 .join('')}
             </select>
             <button class="btn" type="submit">${myEntry ? '🔁 Switch card' : '⚔️ Join queue'}</button>
           </form>
           ${myEntry ? '<form method="post" action="/ranked/queue/leave" style="margin-top:8px"><button class="btn ghost" type="submit">🚪 Leave queue</button></form>' : ''}`
        : '<p class="muted small">No battle-ready cards — grab or repair one in Discord first.</p>'
      : '<p class="muted small"><a href="/auth/discord?next=/ranked">Sign in with Discord</a> to queue from the web.</p>';

    const livePanel = `
      ${flash ? `<div class="callout">${esc(deMarkdown(flash))}</div>` : ''}
      <div class="panel">
        <h3 style="margin-top:0">🟢 Live queue</h3>
        <div class="stat-row">
          <div class="stat"><b id="q-size">${overview.size}</b><span class="muted small">in queue right now</span></div>
          ${user ? `<div class="stat"><b id="q-you">${myStatus}</b><span class="muted small">your status</span></div>` : ''}
        </div>
        ${joinForm}
      </div>`;

    const recentRows = await Promise.all(
      recentMatches.map(async (m) => {
        const [aName, bName] = await Promise.all([resolveUsername(client, m.aId), resolveUsername(client, m.bId)]);
        const winnerName = m.winnerId === m.aId ? aName : bName;
        return `<tr>
          <td><a href="/ranked/match/${m.id}">@${esc(aName)} vs @${esc(bName)}</a></td>
          <td>🏆 @${esc(winnerName)}</td>
          <td>${marginWord(m.marginPct)}</td>
          <td class="small muted" title="${m.createdAt.toISOString()}">${timeAgo(m.createdAt)}</td></tr>`;
      }),
    );
    const recentPanel = recentRows.length
      ? `<h2>⚔️ Recent matches</h2>
         <table><thead><tr><th>Match</th><th>Winner</th><th>How it went</th><th>When</th></tr></thead>
         <tbody id="recent-body">${recentRows.join('')}</tbody></table>`
      : '';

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
             ? `<p class="muted"><b>${esc(season.name)}</b> — ends in ~${Math.max(1, Math.ceil((season.endsAt.getTime() - Date.now()) / 86_400_000))} day(s). Queue right here or with <code>/ranked join</code> in Discord; matches are found automatically against similar ranks.</p>`
             : '<p class="muted">A new season is starting shortly.</p>'
         }
         ${livePanel}
         ${ladderRows.length ? `<table><tr><th>#</th><th>Player</th><th>Tier</th><th>Record</th></tr>${ladderRows.join('')}</table>` : '<p class="muted">Nobody has played a ranked match yet this season — be the first!</p>'}
         ${recentPanel}
         ${rewardsPanel}
         ${lastSeason ? `<h2>🏆 ${esc(lastSeason.name)} — final standings</h2><table><tr><th></th><th>Player</th><th>Tier</th><th>Record</th></tr>${lastSeasonRows.join('')}</table>` : ''}`,
        user,
        RANKED_POLL_SCRIPT,
      ),
    );
  });

  // ---------- Ranked: queue join/leave from the web ----------
  router.post('/ranked/queue', async (req: Request, res: Response) => {
    const id = playerId(req);
    if (!id) {
      res.redirect('/auth/discord?next=/ranked');
      return;
    }
    // joinQueue enforces its own guards (sandbox users rejected, sandbox cards
    // rejected, ownership, durability) — same path the Discord command takes.
    const reply = await joinQueue(id, String(req.body.code ?? ''), { kind: 'web' });
    res.redirect(`/ranked?msg=${encodeURIComponent(deMarkdown(reply.message))}`);
  });

  router.post('/ranked/queue/leave', async (req: Request, res: Response) => {
    const id = playerId(req);
    if (!id) {
      res.redirect('/auth/discord?next=/ranked');
      return;
    }
    const reply = await leaveQueue(id);
    res.redirect(`/ranked?msg=${encodeURIComponent(deMarkdown(reply.message))}`);
  });

  // ---------- Ranked: live state JSON (feeds the page poller) ----------
  router.get('/api/ranked/state', async (req: Request, res: Response) => {
    const id = playerId(req);
    const [overview, recent, myEntry] = await Promise.all([
      queueOverview(),
      prisma.rankedMatch.findMany({ orderBy: { createdAt: 'desc' }, take: 20, select: RECENT_MATCH_SELECT }),
      id ? prisma.rankedQueue.findUnique({ where: { userId: id } }) : Promise.resolve(null),
    ]);
    const recentJson = await Promise.all(
      recent.map(async (m) => {
        const [aName, bName] = await Promise.all([resolveUsername(client, m.aId), resolveUsername(client, m.bId)]);
        return {
          id: m.id,
          aName,
          bName,
          winnerName: m.winnerId === m.aId ? aName : bName,
          margin: marginWord(m.marginPct),
          agoSec: Math.max(0, Math.round((Date.now() - m.createdAt.getTime()) / 1000)),
        };
      }),
    );
    res.json({
      queueSize: overview.size,
      you: id
        ? {
            inQueue: myEntry !== null,
            waitSec: myEntry ? Math.max(0, Math.round((Date.now() - myEntry.joinedAt.getTime()) / 1000)) : 0,
          }
        : null,
      recent: recentJson,
    });
  });

  // ---------- Ranked: full match detail (turn-by-turn replay) ----------
  router.get('/ranked/match/:id', async (req: Request, res: Response) => {
    const user = await pageUser(client, req);
    const matchId = Number.parseInt(String(req.params.id), 10);
    if (!Number.isInteger(matchId) || matchId <= 0) {
      res.redirect('/ranked');
      return;
    }
    const match = await prisma.rankedMatch.findUnique({ where: { id: matchId } });
    if (!match) {
      res.status(404).send(playerPage('Not found', '<h1>Match not found</h1><p class="muted">That match does not exist.</p>', user));
      return;
    }
    const [aName, bName] = await Promise.all([
      resolveUsername(client, match.aId),
      resolveUsername(client, match.bId),
    ]);
    const winnerName = match.winnerId === match.aId ? aName : bName;
    const aTier = rankFor(match.aMmr); // tier AT match time — MMR itself stays hidden
    const bTier = rankFor(match.bMmr);
    const detail = parseMatchDetail(match.detailJson);

    const fighterCard = (side: 'a' | 'b') => {
      const name = side === 'a' ? aName : bName;
      const uid = side === 'a' ? match.aId : match.bId;
      const tier = side === 'a' ? aTier : bTier;
      const won = match.winnerId === uid;
      const d = detail?.[side];
      const hpLeft = side === 'a' ? detail?.aHpLeft : detail?.bHpLeft;
      const hpMax = side === 'a' ? detail?.aHpMax : detail?.bHpMax;
      return `<div class="panel" style="text-align:center;flex:1;min-width:240px">
        ${d ? `<img class="cardimg" src="/img/card/${esc(d.code)}.png" alt="${esc(d.name)}" width="220">` : ''}
        <h3 style="margin:8px 0 2px">${won ? '🏆 ' : ''}${d ? `${esc(d.name)} <span class="muted small">v${d.printNumber}${d.level > 1 ? ` · Lv${d.level}` : ''}</span>` : '<span class="muted">card unknown</span>'}</h3>
        <p class="small" style="margin:4px 0"><a href="/ranked/history/${esc(uid)}">@${esc(name)}</a> · ${tier.emoji} ${tier.name}</p>
        ${d && hpMax ? `<p class="small muted" style="margin:0">❤️ ${hpLeft} / ${hpMax} HP left</p>` : ''}
      </div>`;
    };

    const logPanel = detail
      ? `<h2>📜 Turn-by-turn</h2>
         <div class="panel" style="max-height:480px;overflow-y:auto">
           ${detail.log.map((line) => `<p style="margin:6px 0">${mdLine(line)}</p>`).join('')}
         </div>`
      : '<div class="callout">This match predates full battle logs — only the summary stats above were recorded.</div>';

    res.send(
      playerPage(
        `Ranked match #${match.id}`,
        `<p class="small"><a href="/ranked">← Ranked ladder</a></p>
         <h1>⚔️ @${esc(aName)} vs @${esc(bName)}</h1>
         <p class="muted">🏆 <b>@${esc(winnerName)}</b> took it — a ${marginWord(match.marginPct)} · <span title="${match.createdAt.toISOString()}">${timeAgo(match.createdAt)}</span></p>
         <div style="display:flex;gap:14px;flex-wrap:wrap">${fighterCard('a')}${fighterCard('b')}</div>
         ${logPanel}`,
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
    const filter = parseFilterQuery(req.query as Record<string, unknown>);
    const where = cardWhere(user.id, filter);
    const [total, cards, frames, banners, dyes, wishlist, membership] = await Promise.all([
      prisma.card.count({ where }),
      prisma.card.findMany({
        where,
        include: { definition: true },
        orderBy: cardOrderBy(filter),
        skip: (page - 1) * CARDS_PER_PAGE,
        take: CARDS_PER_PAGE,
      }),
      prisma.userFrame.findMany({ where: { userId: user.id }, include: { card: { include: { definition: true } } } }),
      prisma.userBanner.findMany({ where: { userId: user.id } }),
      prisma.dye.findMany({ where: { ownerId: user.id }, include: { card: { include: { definition: true } } }, orderBy: { createdAt: 'desc' }, take: DYES_SHOWN + 1 }),
      prisma.wishlist.findMany({ where: { userId: user.id }, include: { definition: true } }),
      prisma.clanMember.findUnique({ where: { userId: user.id }, include: { clan: true } }),
    ]);
    const totalPages = Math.max(1, Math.ceil(total / CARDS_PER_PAGE));

    const cardTiles = cards
      .map((card) => {
        const cond = conditionInfo(card.condition);
        const badges = `${card.morph ? ' 🌈' : ''}${card.durability <= 0 ? ' 🤕' : ''}${card.sandboxed ? ' 🧪' : ''}`;
        return `<a class="mini" style="--rar:${rarityColor(card.definition.rarity)}" href="/card/${card.code}"
          data-name="${esc(card.definition.name)}" data-series="${esc(card.definition.series)}">
          <span class="chip">${rarityInfo(card.definition.rarity).short}</span>
          <span class="name"> ${esc(card.definition.name)}${badges}</span>
          <div class="meta">${esc(card.definition.series)}</div>
          <div class="meta">v${card.printNumber} · ${cond.stars}${card.level > 1 ? ` · Lv${card.level}` : ''} · <code>${card.code}</code></div>
        </a>`;
      })
      .join('');

    // Pagination must carry every active filter param, not just the page number.
    const pageHref = (p: number): string => {
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(req.query)) {
        if (k === 'page' || typeof v !== 'string' || v === '') continue;
        params.set(k, v);
      }
      if (p > 1) params.set('page', String(p));
      const s = params.toString();
      return `/me${s ? `?${s}` : ''}`;
    };
    const pager =
      totalPages > 1
        ? `<div class="pager">
            ${page > 1 ? `<a class="btn ghost" href="${pageHref(page - 1)}">← Prev</a>` : ''}
            <span class="muted small">Page ${page} / ${totalPages}</span>
            ${page < totalPages ? `<a class="btn ghost" href="${pageHref(page + 1)}">Next →</a>` : ''}
          </div>`
        : '';

    // Filter bar — a plain GET form so it works with zero JS; the inline
    // script (ME_FILTER_SCRIPT) only adds auto-submit + live narrowing.
    const opt = (value: string, label: string, current: string) =>
      `<option value="${value}"${value === current ? ' selected' : ''}>${label}</option>`;
    const triState = (name: string, label: string, current: boolean | undefined) => {
      const cur = current === undefined ? '' : current ? '1' : '0';
      return `<select name="${name}" title="${label}">
        ${opt('', label + ': any', cur)}${opt('1', label + ': only', cur)}${opt('0', label + ': none', cur)}
      </select>`;
    };
    const inputStyle = 'padding:8px 10px;border:1px solid #d6d9e0;border-radius:10px;font-size:0.88rem;background:#fff';
    const filterBar = `<form id="filter-form" method="get" action="/me" class="panel"
        style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
      <style>#filter-form select,#filter-form input{${inputStyle}}</style>
      <input type="text" id="filter-q" name="q" value="${esc(filter.q)}" placeholder="Search name / series…">
      <select name="rarity">
        ${opt('', 'Any rarity', filter.rarity.join(','))}
        ${(Object.keys(RARITIES) as Rarity[]).map((k) => opt(k, rarityInfo(k).short, filter.rarity.join(','))).join('')}
      </select>
      <select name="cond">
        ${opt('', 'Any condition', filter.cond.join(','))}
        ${['damaged', 'poor', 'good', 'excellent', 'mint'].map((c) => opt(c, c, filter.cond.join(','))).join('')}
      </select>
      <input type="number" name="minLevel" value="${filter.minLevel ?? ''}" placeholder="Lv ≥" min="1" max="${GAME.maxCardLevel}" style="width:70px">
      ${triState('morph', '🌈 Morph', filter.morph)}
      ${triState('dyed', '🧪 Dyed', filter.dyed)}
      ${triState('framed', '🖼️ Framed', filter.framed)}
      <select name="sort">
        ${opt('date', 'Newest', filter.sort)}${opt('rarity', 'Rarity', filter.sort)}${opt('level', 'Level', filter.sort)}${opt('print', 'Version', filter.sort)}${opt('name', 'Name', filter.sort)}
      </select>
      <select name="dir">${opt('desc', '↓ desc', filter.dir)}${opt('asc', '↑ asc', filter.dir)}</select>
      <button class="btn ghost" type="submit">Filter</button>
      ${describeFilter(filter) ? `<a class="small" href="/me">✕ clear</a>` : ''}
    </form>
    ${describeFilter(filter) ? `<p class="small muted">Filtering: ${esc(describeFilter(filter))} — ${total} match${total === 1 ? '' : 'es'}</p>` : ''}`;

    const frameRows = frames
      .map((item) => {
        const def = frameInfo(item.frameSlug);
        const where = item.card
          ? `on <a href="/card/${item.card.code}">${esc(item.card.definition.name)} <code>${item.card.code}</code></a>`
          : '<span class="muted">in inventory</span>';
        return `<tr>
          <td><img src="/img/frame/${esc(item.frameSlug)}.png" alt="" width="46" style="border-radius:6px;vertical-align:middle"></td>
          <td>${esc(def?.name ?? item.frameSlug)}${def?.premium ? ' ⭐' : ''}</td><td>${where}</td></tr>`;
      })
      .join('');

    const dyesTruncated = dyes.length > DYES_SHOWN;
    const dyeTiles = dyes
      .slice(0, DYES_SHOWN)
      .map((dye) => {
        const sandboxed = dye.sandboxed;
        const whereLine = dye.card
          ? `applied to <a href="/card/${dye.card.code}">${esc(dye.card.definition.name)} <code>${dye.card.code}</code></a>`
          : '<span class="muted">in inventory</span>';
        return `<div class="mini" style="--rar:${esc(dye.color)};text-align:center">
          <img src="/img/dye/${dye.id}.png" alt="${esc(dye.name)}" width="110">
          <div class="name">${esc(dyeLabel(dye))}${sandboxed ? ' 🧪' : ''}</div>
          <div class="meta">${esc(dye.pattern)}${dye.mystic ? ' · <b>✦ mystic</b>' : ''}</div>
          <div class="meta">${whereLine}</div>
        </div>`;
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
         ${filterBar}
         ${
           total === 0
             ? describeFilter(filter)
               ? '<p class="muted">No cards match this filter — <a href="/me">clear it</a>.</p>'
               : '<p class="muted">No cards yet — grab a drop in Discord or <a href="/wish">make a wish</a>!</p>'
             : `<div class="grid" id="card-grid">${cardTiles}</div>${pager}`
         }

         <h2>Frames (${frames.length})</h2>
         ${frames.length ? `<table><tr><th></th><th>Frame</th><th>Location</th></tr>${frameRows}</table>` : '<p class="muted">None yet — browse <code>/shop frames</code> in Discord.</p>'}

         <h2>Dyes${dyesTruncated ? ` (${DYES_SHOWN}+)` : ` (${dyes.length})`}</h2>
         ${dyes.length ? `<div class="grid">${dyeTiles}</div>${dyesTruncated ? `<p class="small muted">Showing newest ${DYES_SHOWN}.</p>` : ''}` : `<p class="muted">None yet — roll one with <code>/dye buy</code> in Discord (💎 ${GAME.dyeCostGems}).</p>`}

         <h2>Banners (${banners.length})</h2>
         ${banners.length ? `<table><tr><th>Banner</th><th>Status</th></tr>${bannerRows}</table>` : '<p class="muted">None yet — browse <code>/shop banners</code> in Discord.</p>'}

         <h2>Wishlist (${wishlist.length}/${GAME.wishlistMax})</h2>
         ${
           wishlist.length
             ? `<p>${wishlist.map((w) => `<span class="chip" style="--rar:${rarityColor(w.definition.rarity)}">${esc(w.definition.name)}</span>`).join(' ')}</p>`
             : '<p class="muted">Track characters with <code>/wishlist add</code> to get pinged when they drop.</p>'
         }`,
        user,
        ME_FILTER_SCRIPT,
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

  // Frame preview: a fixed sample card wearing the frame (catalog thumbnails).
  router.get('/img/frame/:slug.png', async (req: Request, res: Response) => {
    const slug = String(req.params.slug);
    const def = frameInfo(slug);
    if (!def) {
      res.status(404).end();
      return;
    }
    const key = `frame|${slug}`;
    let buffer = imageCache.get(key);
    if (!buffer) {
      buffer = cachePut(
        key,
        await renderCard({
          slug: 'frame-preview',
          name: def.name,
          series: 'Frame preview',
          rarity: 'sr',
          printNumber: 1,
          condition: 'mint',
          frameSlug: slug,
        }),
      );
    }
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.end(buffer);
  });

  // An owned dye's unique splash swatch.
  router.get('/img/dye/:id.png', async (req: Request, res: Response) => {
    const id = Number.parseInt(String(req.params.id), 10);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(404).end();
      return;
    }
    const key = `dye|${id}`;
    let buffer = imageCache.get(key);
    if (!buffer) {
      const dye = await prisma.dye.findUnique({ where: { id } });
      if (!dye) {
        res.status(404).end();
        return;
      }
      buffer = cachePut(key, await renderDyeSwatch({ color: dye.color, pattern: dye.pattern, mystic: dye.mystic, name: dye.name, id: dye.id }));
    }
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.end(buffer);
  });

  // Deterministic per-pattern sample swatches for the cosmetics explainer.
  const DYE_SAMPLE_COLORS: Record<string, string> = {
    solid: '#e8425a',
    gradient: '#5865f2',
    stripes: '#2ecc9d',
    speckle: '#f1c40f',
    glow: '#a55ce8',
    dual: '#3ec6ea',
    mystic: '#ff66cc',
  };
  router.get('/img/dye-sample/:pattern.png', async (req: Request, res: Response) => {
    const pattern = String(req.params.pattern);
    const color = DYE_SAMPLE_COLORS[pattern];
    if (!color) {
      res.status(404).end();
      return;
    }
    const key = `dye-sample|${pattern}`;
    let buffer = imageCache.get(key);
    if (!buffer) {
      buffer = cachePut(key, await renderDyeSwatch({ color, pattern, mystic: pattern === 'mystic', name: `sample-${pattern}` }));
    }
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=3600');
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
