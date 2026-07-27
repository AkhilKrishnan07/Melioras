// Player-facing site: home, guide, collection, and wishing from the browser.
import { Client } from 'discord.js';
import express, { Request, Response, Router } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { panelConfig } from '../config';
import { conditionInfo, nextCondition } from '../lib/condition';
import { GAME } from '../lib/constants';
import { allBanners, allFrames, bannerInfo, frameInfo } from '../lib/cosmetics';
import { ensureUser, prisma } from '../lib/db';
import { ALL_DYE_PATTERNS, dyeLabel } from '../lib/dyeGen';
import { renderDyeSwatch } from '../lib/dyeSwatch';
import { pickWishCard, startWish } from '../lib/gacha';
import { burnCard, burnValue } from '../lib/burn';
import {
  applyDye,
  applyFrame,
  buyBanner,
  buyDyeWeb,
  buyFrame,
  equipBanner,
  removeDye,
  removeFrame,
  unequipBanner,
} from '../lib/cosmeticsActions';
import { acceptChallenge, cancelChallenge, createChallenge, declineChallenge, getChallenge, listMyChallenges } from '../lib/battleChallenge';
import { createClan, joinClan, leaveClan } from '../lib/clanActions';
import { getSeasonStandings } from '../lib/seasons';
import {
  createWebTradeSession,
  getTradeSession,
  itemLine,
  userOpenTrades,
  webTradeAction,
  WebTradeAction,
} from '../lib/tradeSession';
import { claimDaily } from '../lib/daily';
import { repairCard } from '../lib/repair';
import { upgradeCard } from '../lib/upgrade';
import { addWish, removeWish } from '../lib/wishlistActions';
import { browseListings, buyListing, cancelListing, createListing, marketCurrencyLabel, MarketCurrency } from '../lib/market';
import { marginWord, playRankedMatch, playerMatchHistory, poolOverview } from '../lib/matchmaking';
import { morphLabel } from '../lib/morph';
import { isProvisional, rankFor } from '../lib/rank';
import { currentRankedSeason, describeBundle, parseSeasonSchedule } from '../lib/rankedSeason';
import { renderProfile } from '../lib/profileRender';
import { RARITIES, Rarity, rarityInfo } from '../lib/rarity';
import { renderCard } from '../lib/render';
import { computeStats, swiftnessGrade } from '../lib/stats';
import { REASON_LABEL } from '../lib/cardHistory';
import { esc, playerPage, rarityColor, timeAgo, PageUser } from './layout';
import { csrfField, playerId, verifyCsrf } from './auth';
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

/** External source links (character bio · series) as HTML, or '' when none. */
function webSourceLinks(sourceUrl: string | null, seriesUrl: string | null): string {
  const parts: string[] = [];
  if (sourceUrl) parts.push(`<a href="${esc(sourceUrl)}" target="_blank" rel="noopener">Character bio ↗</a>`);
  if (seriesUrl) parts.push(`<a href="${esc(seriesUrl)}" target="_blank" rel="noopener">Series ↗</a>`);
  return parts.join(' · ');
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

/** Render a ?msg= (success) or ?err= (error) flash callout from the query. */
function flashBanner(req: Request): string {
  const ok = typeof req.query.msg === 'string' ? req.query.msg.slice(0, 400) : null;
  const err = typeof req.query.err === 'string' ? req.query.err.slice(0, 400) : null;
  if (ok) return `<div class="callout">${esc(deMarkdown(ok))}</div>`;
  if (err) return `<div class="callout error">${esc(deMarkdown(err))}</div>`;
  return '';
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

  // Every state-changing POST on the player site must carry a valid CSRF token
  // (csrfField() emits it into each form). GETs and the OAuth/login routes in
  // authRouter are untouched.
  router.use((req: Request, res: Response, next) => {
    if (req.method !== 'POST') return next();
    if (!verifyCsrf(req)) {
      res.status(403).send(playerPage('Blocked', '<h1>Request blocked</h1><p class="muted">Your session token was missing or stale — go back and try again.</p>', null));
      return;
    }
    next();
  });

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
        const isMine = user && l.sellerId === user.id;
        const action = isMine
          ? `<form method="post" action="/market/cancel">${csrfField(req)}<input type="hidden" name="id" value="${esc(l.id)}"><button class="btn ghost" type="submit" style="width:100%;margin-top:8px">❌ Cancel listing</button></form>`
          : user
            ? `<form method="post" action="/market/buy">${csrfField(req)}<input type="hidden" name="id" value="${esc(l.id)}"><button class="btn" type="submit" style="width:100%;margin-top:8px">🛒 Buy for ${l.price.toLocaleString()} ${esc(marketCurrencyLabel(l.currency))}</button></form>`
            : `<div class="meta muted" style="margin-top:8px"><a href="/auth/discord?next=/market">Sign in</a> to buy</div>`;
        return `<div class="mini" style="--rar:${rarityColor(l.card.definition.rarity)}">
          <a href="/card/${l.card.code}" style="display:block;color:inherit">
            <span class="chip">${rarityInfo(l.card.definition.rarity).short}</span>
            <span class="name"> ${esc(l.card.definition.name)}${badges}</span>
            <div class="meta">${esc(l.card.definition.series)}</div>
            <div class="meta">v${l.card.printNumber} · <code>${l.card.code}</code></div>
            <div class="meta"><b>${l.price.toLocaleString()} ${esc(marketCurrencyLabel(l.currency))}</b>${isMine ? ' <span class="muted">· your listing</span>' : ''}</div>
          </a>
          ${action}
        </div>`;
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
         <p class="muted">Cards listed for a fixed price. Buy right here, or list your own from any card's page (also <code>/market</code> in Discord).</p>
         ${flashBanner(req)}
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

  // ---------- Marketplace actions (sell / buy / cancel) ----------
  router.post('/market/sell', async (req: Request, res: Response) => {
    const id = playerId(req);
    if (!id) {
      res.redirect('/auth/discord?next=/market');
      return;
    }
    const code = String(req.body.code ?? '');
    const price = Number.parseInt(String(req.body.price ?? ''), 10);
    const currency: MarketCurrency = req.body.currency === 'balance' ? 'balance' : 'tickets';
    const reply = await createListing(id, code, price, currency);
    // Back to the card page so the seller sees the new listing state inline.
    res.redirect(`/card/${encodeURIComponent(code.toUpperCase())}?${reply.ok ? 'msg' : 'err'}=${encodeURIComponent(deMarkdown(reply.message))}`);
  });

  router.post('/market/buy', async (req: Request, res: Response) => {
    const id = playerId(req);
    if (!id) {
      res.redirect('/auth/discord?next=/market');
      return;
    }
    const reply = await buyListing(id, String(req.body.id ?? '').trim());
    const dest = reply.ok && reply.card ? `/card/${encodeURIComponent(reply.card.code)}` : '/market';
    res.redirect(`${dest}?${reply.ok ? 'msg' : 'err'}=${encodeURIComponent(deMarkdown(reply.message))}`);
  });

  router.post('/market/cancel', async (req: Request, res: Response) => {
    const id = playerId(req);
    if (!id) {
      res.redirect('/auth/discord?next=/market');
      return;
    }
    const reply = await cancelListing(id, String(req.body.id ?? '').trim());
    res.redirect(`/market?${reply.ok ? 'msg' : 'err'}=${encodeURIComponent(deMarkdown(reply.message))}`);
  });

  // ---------- Wallet actions (daily / repair / burn) ----------
  router.post('/daily', async (req: Request, res: Response) => {
    const id = playerId(req);
    if (!id) {
      res.redirect('/auth/discord?next=/me');
      return;
    }
    const reply = await claimDaily(id);
    res.redirect(`/me?${reply.ok ? 'msg' : 'err'}=${encodeURIComponent(deMarkdown(reply.message))}`);
  });

  router.post('/repair', async (req: Request, res: Response) => {
    const id = playerId(req);
    if (!id) {
      res.redirect('/auth/discord?next=/me');
      return;
    }
    const code = String(req.body.code ?? '');
    const reply = await repairCard(id, code);
    res.redirect(`/card/${encodeURIComponent(code.toUpperCase())}?${reply.ok ? 'msg' : 'err'}=${encodeURIComponent(deMarkdown(reply.message))}`);
  });

  router.post('/upgrade', async (req: Request, res: Response) => {
    const id = playerId(req);
    if (!id) {
      res.redirect('/auth/discord?next=/me');
      return;
    }
    const code = String(req.body.code ?? '');
    const reply = await upgradeCard(id, code);
    res.redirect(`/card/${encodeURIComponent(code.toUpperCase())}?${reply.ok ? 'msg' : 'err'}=${encodeURIComponent(deMarkdown(reply.message))}`);
  });

  router.post('/burn', async (req: Request, res: Response) => {
    const id = playerId(req);
    if (!id) {
      res.redirect('/auth/discord?next=/me');
      return;
    }
    const code = String(req.body.code ?? '').toUpperCase();

    // Two-step: a first POST (no confirm) renders a confirmation page; only a
    // POST carrying confirm=1 actually destroys the card.
    if (req.body.confirm === '1') {
      const reply = await burnCard(id, code);
      res.redirect(reply.ok ? `/me?msg=${encodeURIComponent(deMarkdown(reply.message))}` : `/card/${encodeURIComponent(code)}?err=${encodeURIComponent(deMarkdown(reply.message))}`);
      return;
    }

    const card = await prisma.card.findUnique({ where: { code }, include: { definition: true } });
    if (!card || card.ownerId !== id) {
      res.redirect(`/card/${encodeURIComponent(code)}?err=${encodeURIComponent(`You don't own a card with code ${code}.`)}`);
      return;
    }
    const dust = burnValue(card.definition.rarity, card.condition, card.morph);
    res.send(
      playerPage(
        'Confirm burn',
        `<p class="small"><a href="/card/${encodeURIComponent(code)}">← Back to card</a></p>
         <h1>🔥 Burn ${esc(card.definition.name)}?</h1>
         <div class="callout error">This <b>permanently destroys</b> <code>${esc(card.code)}</code> (v${card.printNumber}${card.morph ? ' · 🌈 morph' : ''}). It cannot be undone.</div>
         <p class="muted">You'll receive <b>✨ ${dust.toLocaleString()} ${esc(GAME.dustName)}</b>.</p>
         <form method="post" action="/burn">
           ${csrfField(req)}
           <input type="hidden" name="code" value="${esc(code)}">
           <input type="hidden" name="confirm" value="1">
           <button class="btn" type="submit" style="background:#c0392b">🔥 Yes, burn it</button>
           &nbsp;<a class="btn ghost" href="/card/${encodeURIComponent(code)}">Cancel</a>
         </form>`,
        await pageUser(client, req),
      ),
    );
  });

  // ---------- Cosmetics actions (frame / banner / dye buy & apply) ----------
  const flash = (reply: { ok: boolean; message: string }) => `${reply.ok ? 'msg' : 'err'}=${encodeURIComponent(deMarkdown(reply.message))}`;
  const requirePlayer = (req: Request, res: Response, next: string): string | null => {
    const id = playerId(req);
    if (!id) res.redirect(`/auth/discord?next=${encodeURIComponent(next)}`);
    return id;
  };

  router.post('/cosmetics/frame/buy', async (req: Request, res: Response) => {
    const id = requirePlayer(req, res, '/cosmetics');
    if (!id) return;
    const reply = await buyFrame(id, String(req.body.name ?? ''));
    res.redirect(`/cosmetics?${flash(reply)}`);
  });

  router.post('/cosmetics/frame/apply', async (req: Request, res: Response) => {
    const id = requirePlayer(req, res, '/me');
    if (!id) return;
    const code = String(req.body.code ?? '').toUpperCase();
    const reply = await applyFrame(id, String(req.body.name ?? ''), code);
    res.redirect(`/card/${encodeURIComponent(code)}?${flash(reply)}`);
  });

  router.post('/cosmetics/frame/remove', async (req: Request, res: Response) => {
    const id = requirePlayer(req, res, '/me');
    if (!id) return;
    const code = String(req.body.code ?? '').toUpperCase();
    const reply = await removeFrame(id, code);
    res.redirect(`/card/${encodeURIComponent(code)}?${flash(reply)}`);
  });

  router.post('/cosmetics/banner/buy', async (req: Request, res: Response) => {
    const id = requirePlayer(req, res, '/cosmetics');
    if (!id) return;
    const reply = await buyBanner(id, String(req.body.name ?? ''));
    res.redirect(`/cosmetics?${flash(reply)}`);
  });

  router.post('/cosmetics/banner/equip', async (req: Request, res: Response) => {
    const id = requirePlayer(req, res, '/me');
    if (!id) return;
    const reply = await equipBanner(id, String(req.body.name ?? ''));
    res.redirect(`/me?${flash(reply)}`);
  });

  router.post('/cosmetics/banner/unequip', async (req: Request, res: Response) => {
    const id = requirePlayer(req, res, '/me');
    if (!id) return;
    const reply = await unequipBanner(id);
    res.redirect(`/me?${flash(reply)}`);
  });

  router.post('/cosmetics/dye/buy', async (req: Request, res: Response) => {
    const id = requirePlayer(req, res, '/cosmetics');
    if (!id) return;
    const reply = await buyDyeWeb(id);
    res.redirect(`/me?${flash(reply)}`);
  });

  router.post('/cosmetics/dye/apply', async (req: Request, res: Response) => {
    const id = requirePlayer(req, res, '/me');
    if (!id) return;
    const code = String(req.body.code ?? '').toUpperCase();
    const reply = await applyDye(id, Number.parseInt(String(req.body.dye ?? ''), 10), code);
    res.redirect(`/card/${encodeURIComponent(code)}?${flash(reply)}`);
  });

  router.post('/cosmetics/dye/remove', async (req: Request, res: Response) => {
    const id = requirePlayer(req, res, '/me');
    if (!id) return;
    const code = String(req.body.code ?? '').toUpperCase();
    const reply = await removeDye(id, code);
    res.redirect(`/card/${encodeURIComponent(code)}?${flash(reply)}`);
  });

  // ---------- Wishlist actions ----------
  router.post('/wishlist/add', async (req: Request, res: Response) => {
    const id = requirePlayer(req, res, '/me');
    if (!id) return;
    const reply = await addWish(id, String(req.body.slug ?? ''));
    res.redirect(`/me?${flash(reply)}`);
  });

  router.post('/wishlist/remove', async (req: Request, res: Response) => {
    const id = requirePlayer(req, res, '/me');
    if (!id) return;
    const reply = await removeWish(id, String(req.body.slug ?? ''));
    res.redirect(`/me?${flash(reply)}`);
  });

  // ---------- Leaderboard (public) ----------
  router.get('/leaderboard', async (req: Request, res: Response) => {
    const user = await pageUser(client, req);
    const type = req.query.type === 'tickets' || req.query.type === 'stardust' ? req.query.type : 'cards';

    let rows: { id: string; value: number; label: string }[];
    if (type === 'tickets') {
      const users = await prisma.user.findMany({ where: { tickets: { gt: 0 } }, orderBy: { tickets: 'desc' }, take: 25 });
      rows = users.map((u) => ({ id: u.id, value: u.tickets, label: `🎟️ ${u.tickets.toLocaleString()}` }));
    } else if (type === 'stardust') {
      const users = await prisma.user.findMany({ where: { balance: { gt: 0 } }, orderBy: { balance: 'desc' }, take: 25 });
      rows = users.map((u) => ({ id: u.id, value: u.balance, label: `✨ ${u.balance.toLocaleString()}` }));
    } else {
      const groups = await prisma.card.groupBy({
        by: ['ownerId'],
        where: { ownerId: { not: null } },
        _count: { _all: true },
        orderBy: { _count: { id: 'desc' } },
        take: 25,
      });
      rows = groups.map((g) => ({ id: String(g.ownerId), value: g._count._all, label: `🎴 ${g._count._all.toLocaleString()} cards` }));
    }

    const medal = (i: number) => ['🥇', '🥈', '🥉'][i] ?? `#${i + 1}`;
    const body = await Promise.all(
      rows.map(async (r, i) => {
        const name = await resolveUsername(client, r.id);
        return `<tr><td>${medal(i)}</td><td>@${esc(name)}</td><td>${r.label}</td></tr>`;
      }),
    );

    const tab = (val: string, label: string) =>
      `<a href="/leaderboard?type=${val}" class="${type === val ? '' : 'ghost'}" style="text-decoration:none">${label}</a>`;

    res.send(
      playerPage(
        'Leaderboard',
        `<h1>🏆 Leaderboard</h1>
         <div class="toc">${tab('cards', 'Cards owned')} ${tab('tickets', GAME.ticketName)} ${tab('stardust', GAME.dustName)}</div>
         ${body.length ? `<table><tr><th></th><th>Player</th><th>Total</th></tr>${body.join('')}</table>` : '<p class="muted">Nothing here yet — be the first!</p>'}`,
        user,
      ),
    );
  });

  // ---------- Clans ----------
  router.get('/clan', async (req: Request, res: Response) => {
    const user = await pageUser(client, req);
    const [membership, topClans, standings] = await Promise.all([
      user
        ? prisma.clanMember.findUnique({ where: { userId: user.id }, include: { clan: { include: { members: true } } } })
        : Promise.resolve(null),
      prisma.clan.findMany({ orderBy: { warPoints: 'desc' }, take: 25 }),
      getSeasonStandings(),
    ]);

    let minePanel: string;
    if (!user) {
      minePanel = '<p class="muted"><a href="/auth/discord?next=/clan">Sign in with Discord</a> to found or join a clan.</p>';
    } else if (membership) {
      const clanRow = membership.clan;
      const top = [...clanRow.members].sort((a, b) => b.points - a.points).slice(0, 10);
      const contributorRows = await Promise.all(
        top.map(async (m, i) => `<tr><td>#${i + 1}</td><td>@${esc(await resolveUsername(client, m.userId))}${m.userId === clanRow.leaderId ? ' 👑' : ''}</td><td>${m.points.toLocaleString()} pts</td></tr>`),
      );
      minePanel = `<div class="panel">
        <h3 style="margin-top:0">🏯 ${esc(clanRow.name)}</h3>
        <div class="stat-row">
          <div class="stat"><b>${clanRow.members.length}</b><span class="muted small">members</span></div>
          <div class="stat"><b>⚔️ ${clanRow.warPoints.toLocaleString()}</b><span class="muted small">war points</span></div>
          <div class="stat"><b>@${esc(await resolveUsername(client, clanRow.leaderId))}</b><span class="muted small">leader</span></div>
        </div>
        <table style="margin-top:12px"><tr><th></th><th>Member</th><th>Contributed</th></tr>${contributorRows.join('')}</table>
        <form method="post" action="/clan/leave" style="margin-top:12px">${csrfField(req)}<button class="btn ghost" type="submit">🚪 Leave clan</button></form>
      </div>`;
    } else {
      minePanel = `<div class="grid">
        <div class="panel">
          <h3 style="margin-top:0">Found a clan</h3>
          <p class="small muted">Costs 🎟️ ${GAME.clanCreateCostTickets} ${esc(GAME.ticketName)}.</p>
          <form method="post" action="/clan/create" style="display:flex;gap:6px;flex-wrap:wrap">${csrfField(req)}
            <input type="text" name="name" placeholder="Clan name" minlength="3" maxlength="24" required style="padding:9px 12px;border:1px solid #d6d9e0;border-radius:10px">
            <button class="btn" type="submit">Create</button>
          </form>
        </div>
        <div class="panel">
          <h3 style="margin-top:0">Join a clan</h3>
          <p class="small muted">Exact name, case-sensitive.</p>
          <form method="post" action="/clan/join" style="display:flex;gap:6px;flex-wrap:wrap">${csrfField(req)}
            <input type="text" name="name" placeholder="Clan name" maxlength="24" required style="padding:9px 12px;border:1px solid #d6d9e0;border-radius:10px">
            <button class="btn ghost" type="submit">Join</button>
          </form>
        </div>
      </div>`;
    }

    const medals = ['🥇', '🥈', '🥉'];
    const clanRows = topClans
      .map((c, i) => `<tr><td>${medals[i] ?? `#${i + 1}`}</td><td>${esc(c.name)}</td><td>⚔️ ${c.warPoints.toLocaleString()} pts</td></tr>`)
      .join('');

    const warRows = standings.topClans
      .map((c, i) => `<tr><td>${medals[i] ?? `#${i + 1}`}</td><td>${esc(c.name)}</td><td>⚔️ ${c.warPoints.toLocaleString()} pts</td></tr>`)
      .join('');
    const rewardsLine = GAME.seasonRewardTickets
      .map((t, i) => `${medals[i]} every member: 🎟️ ${t} + 💎 ${GAME.seasonRewardGems[i]}`)
      .join(' · ');
    const warPanel = `<div class="panel">
      <h3 style="margin-top:0">⚔️ Clan War — Season ${standings.season?.number ?? '?'}</h3>
      ${
        standings.season
          ? `<p class="small muted">Ends in ~${Math.max(1, Math.ceil((standings.season.endsAt.getTime() - Date.now()) / 86_400_000))} day(s) — ${standings.season.endsAt.toLocaleString()}.</p>`
          : '<p class="small muted">A new season is starting shortly.</p>'
      }
      ${warRows ? `<table><tr><th></th><th>Clan</th><th>War points</th></tr>${warRows}</table>` : '<p class="muted small">No war points scored yet this season — win ranked duels for your clan!</p>'}
      <p class="small muted" style="margin-top:10px">Season rewards: ${rewardsLine}</p>
      ${standings.lastWinner ? `<p class="small muted">Last season's (${standings.lastWinner.seasonNumber}) champions: <b>${esc(standings.lastWinner.clanName)}</b> (${standings.lastWinner.points.toLocaleString()} pts)</p>` : ''}
    </div>`;

    res.send(
      playerPage(
        'Clans',
        `<h1>🏯 Clans</h1>
         <p class="muted">Team up and earn war points from battles. War-season standings pay out to every member.</p>
         ${flashBanner(req)}
         ${minePanel}
         ${warPanel}
         <h2>🏆 Clan leaderboard</h2>
         ${topClans.length ? `<table><tr><th></th><th>Clan</th><th>War points</th></tr>${clanRows}</table>` : '<p class="muted">No clans yet — found the first!</p>'}`,
        user,
      ),
    );
  });

  router.post('/clan/create', async (req: Request, res: Response) => {
    const id = requirePlayer(req, res, '/clan');
    if (!id) return;
    const reply = await createClan(id, String(req.body.name ?? ''));
    res.redirect(`/clan?${flash(reply)}`);
  });

  router.post('/clan/join', async (req: Request, res: Response) => {
    const id = requirePlayer(req, res, '/clan');
    if (!id) return;
    const reply = await joinClan(id, String(req.body.name ?? ''));
    res.redirect(`/clan?${flash(reply)}`);
  });

  router.post('/clan/leave', async (req: Request, res: Response) => {
    const id = requirePlayer(req, res, '/clan');
    if (!id) return;
    const reply = await leaveClan(id);
    res.redirect(`/clan?${flash(reply)}`);
  });

  // ---------- Battle challenges (async, web-only surface) ----------
  const battleCardOptions = async (userId: string) => {
    const dbUser = await ensureUser(userId);
    return prisma.card.findMany({
      where: { ownerId: userId, sandboxed: dbUser.sandboxActive, durability: { gt: 0 } },
      include: { definition: true },
      orderBy: [{ level: 'desc' }, { createdAt: 'desc' }],
      take: 50,
    });
  };
  const cardSelect = (name: string, cards: Awaited<ReturnType<typeof battleCardOptions>>) =>
    `<select name="${name}" style="padding:9px 12px;border:1px solid #d6d9e0;border-radius:10px;max-width:100%">
       ${cards.map((c) => `<option value="${c.code}">${esc(c.definition.name)} v${c.printNumber}${c.level > 1 ? ` Lv${c.level}` : ''} · ${c.code}</option>`).join('')}
     </select>`;

  router.get('/battle', async (req: Request, res: Response) => {
    const user = await pageUser(client, req);
    if (!user) {
      res.send(
        playerPage(
          'Battle',
          `<div class="hero"><h1>⚔️ Battle</h1><p>Sign in with Discord to challenge other players from the browser.</p>
           <a class="btn big" href="/auth/discord?next=/battle">Sign in with Discord</a></div>`,
          null,
        ),
      );
      return;
    }
    const [{ incoming, outgoing, recent }, myCards] = await Promise.all([listMyChallenges(user.id), battleCardOptions(user.id)]);

    const rowFor = async (c: (typeof incoming)[number], perspective: 'incoming' | 'outgoing') => {
      const otherId = perspective === 'incoming' ? c.challengerId : c.opponentId;
      const other = await resolveUsername(client, otherId);
      return `<tr><td><a href="/battle/${esc(c.id)}">${perspective === 'incoming' ? `@${esc(other)} challenges you` : `You challenged @${esc(other)}`}</a></td><td class="small muted">${timeAgo(c.createdAt)}</td></tr>`;
    };
    const incomingRows = await Promise.all(incoming.map((c) => rowFor(c, 'incoming')));
    const outgoingRows = await Promise.all(outgoing.map((c) => rowFor(c, 'outgoing')));
    const recentRows = await Promise.all(
      recent.map(async (c) => {
        const [a, b] = await Promise.all([resolveUsername(client, c.challengerId), resolveUsername(client, c.opponentId)]);
        const winnerName = c.winnerId === c.challengerId ? a : b;
        return `<tr><td><a href="/battle/${esc(c.id)}">@${esc(a)} vs @${esc(b)}</a></td><td>🏆 @${esc(winnerName)}</td><td class="small muted">${c.resolvedAt ? timeAgo(c.resolvedAt) : ''}</td></tr>`;
      }),
    );

    const createForm =
      myCards.length > 0
        ? `<form method="post" action="/battle" style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">
             ${csrfField(req)}
             <input type="text" name="opponent" placeholder="Opponent's Discord user ID" pattern="\\d{15,21}" required style="padding:9px 12px;border:1px solid #d6d9e0;border-radius:10px">
             ${cardSelect('code', myCards)}
             <button class="btn" type="submit">⚔️ Send challenge</button>
           </form>`
        : '<p class="muted small">No battle-ready cards — grab, pull, or repair one first.</p>';

    res.send(
      playerPage(
        'Battle',
        `<h1>⚔️ Battle challenges</h1>
         <p class="muted">Challenge another player asynchronously — they can accept whenever, no need to both be online at once. Expires after ${GAME.battleChallengeExpireMinutes} minutes unanswered.</p>
         ${flashBanner(req)}
         <div class="panel"><h3 style="margin-top:0">Challenge someone</h3>${createForm}</div>
         <h2>Waiting on you (${incoming.length})</h2>
         ${incomingRows.length ? `<table><tr><th>Challenge</th><th>Sent</th></tr>${incomingRows.join('')}</table>` : '<p class="muted">Nobody has challenged you.</p>'}
         <h2>Waiting on them (${outgoing.length})</h2>
         ${outgoingRows.length ? `<table><tr><th>Challenge</th><th>Sent</th></tr>${outgoingRows.join('')}</table>` : '<p class="muted">No outgoing challenges.</p>'}
         <h2>Recent results</h2>
         ${recentRows.length ? `<table><tr><th>Match</th><th>Winner</th><th>When</th></tr>${recentRows.join('')}</table>` : '<p class="muted">No battles yet.</p>'}`,
        user,
      ),
    );
  });

  router.post('/battle', async (req: Request, res: Response) => {
    const id = requirePlayer(req, res, '/battle');
    if (!id) return;
    const opponentId = String(req.body.opponent ?? '').trim();
    const reply = await createChallenge(id, opponentId, String(req.body.code ?? ''));
    if (reply.ok) {
      // Best-effort DM — a closed DM is fine, the website is the record either way.
      const challengerName = await resolveUsername(client, id);
      void client.users
        .fetch(opponentId)
        .then((u) => u.send(`⚔️ **@${challengerName}** challenged you to a battle! Respond at ${panelConfig.publicUrl}/battle/${reply.challengeId}`))
        .catch(() => undefined);
    }
    res.redirect(`/battle?${flash(reply)}`);
  });

  router.get('/battle/:id', async (req: Request, res: Response) => {
    const user = await pageUser(client, req);
    const c = await getChallenge(String(req.params.id));
    if (!c) {
      res.status(404).send(playerPage('Battle', '<h1>Challenge not found</h1><p class="muted">That challenge does not exist.</p>', user));
      return;
    }
    const [challengerName, opponentName] = await Promise.all([resolveUsername(client, c.challengerId), resolveUsername(client, c.opponentId)]);
    const viewerIsChallenger = user?.id === c.challengerId;
    const viewerIsOpponent = user?.id === c.opponentId;

    let body: string;
    if (c.status === 'resolved') {
      const detail = parseMatchDetail(c.resultJson);
      const winnerName = c.winnerId === c.challengerId ? challengerName : opponentName;
      const fighterPanel = (side: 'a' | 'b') => {
        const d = detail?.[side];
        const name = side === 'a' ? challengerName : opponentName;
        const uid = side === 'a' ? c.challengerId : c.opponentId;
        const won = c.winnerId === uid;
        const hpLeft = side === 'a' ? detail?.aHpLeft : detail?.bHpLeft;
        const hpMax = side === 'a' ? detail?.aHpMax : detail?.bHpMax;
        return `<div class="panel" style="text-align:center;flex:1;min-width:220px">
          ${d ? `<img class="cardimg" src="/img/card/${esc(d.code)}.png" alt="${esc(d.name)}" width="200">` : ''}
          <h3 style="margin:8px 0 2px">${won ? '🏆 ' : ''}${d ? `${esc(d.name)} <span class="muted small">v${d.printNumber}${d.level > 1 ? ` · Lv${d.level}` : ''}</span>` : ''}</h3>
          <p class="small muted" style="margin:0">@${esc(name)}${hpMax ? ` · ❤️ ${hpLeft}/${hpMax}` : ''}</p>
        </div>`;
      };
      body = `<h1>⚔️ @${esc(challengerName)} vs @${esc(opponentName)}</h1>
        <p class="muted">🏆 <b>@${esc(winnerName)}</b> won${c.resolvedAt ? ` · ${timeAgo(c.resolvedAt)}` : ''}</p>
        <div style="display:flex;gap:14px;flex-wrap:wrap">${fighterPanel('a')}${fighterPanel('b')}</div>
        ${detail ? `<h2>📜 Turn-by-turn</h2><div class="panel" style="max-height:400px;overflow-y:auto">${detail.log.map((l) => `<p style="margin:6px 0">${mdLine(l)}</p>`).join('')}</div>` : ''}`;
    } else {
      const statusLabel: Record<string, string> = {
        pending: '⏳ Waiting for a response.',
        declined: 'Declined.',
        cancelled: 'Cancelled.',
        expired: '⌛ Expired unanswered.',
      };
      let actions = '';
      if (c.status === 'pending' && viewerIsOpponent) {
        const myCards = await battleCardOptions(user!.id);
        actions = myCards.length
          ? `<form method="post" action="/battle/${esc(c.id)}" style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">
               ${csrfField(req)}<input type="hidden" name="action" value="accept">
               ${cardSelect('code', myCards)}
               <button class="btn" type="submit">⚔️ Accept &amp; fight</button>
             </form>
             <form method="post" action="/battle/${esc(c.id)}" style="margin-top:8px">${csrfField(req)}<input type="hidden" name="action" value="decline"><button class="btn ghost" type="submit">Decline</button></form>`
          : '<p class="muted small">No battle-ready cards to accept with.</p>';
      } else if (c.status === 'pending' && viewerIsChallenger) {
        actions = `<form method="post" action="/battle/${esc(c.id)}">${csrfField(req)}<input type="hidden" name="action" value="cancel"><button class="btn ghost" type="submit">Cancel challenge</button></form>`;
      }
      body = `<h1>⚔️ @${esc(challengerName)} challenges @${esc(opponentName)}</h1>
        <p class="muted">Their fighter: <code>${esc(c.challengerCode)}</code></p>
        <div class="callout${c.status === 'pending' ? '' : ' error'}">${statusLabel[c.status] ?? c.status}</div>
        ${actions}`;
    }

    res.send(playerPage('Battle', `<p class="small"><a href="/battle">← Your battles</a></p>${flashBanner(req)}${body}`, user));
  });

  router.post('/battle/:id', async (req: Request, res: Response) => {
    const challengeId = String(req.params.id);
    const id = requirePlayer(req, res, `/battle/${challengeId}`);
    if (!id) return;
    const action = String(req.body.action ?? '');

    if (action === 'accept') {
      const reply = await acceptChallenge(id, challengeId, String(req.body.code ?? ''));
      res.redirect(`/battle/${encodeURIComponent(challengeId)}?${flash(reply)}`);
      return;
    }
    if (action === 'decline') {
      const reply = await declineChallenge(id, challengeId);
      res.redirect(`/battle?${flash(reply)}`);
      return;
    }
    if (action === 'cancel') {
      const reply = await cancelChallenge(id, challengeId);
      res.redirect(`/battle?${flash(reply)}`);
      return;
    }
    res.redirect('/battle');
  });

  // ---------- Trade (web session) ----------
  router.get('/trade', async (req: Request, res: Response) => {
    const user = await pageUser(client, req);
    if (!user) {
      res.send(
        playerPage(
          'Trade',
          `<div class="hero"><h1>🔄 Trade</h1><p>Sign in with Discord to build trade offers from the browser.</p>
           <a class="btn big" href="/auth/discord?next=/trade">Sign in with Discord</a></div>`,
          null,
        ),
      );
      return;
    }
    const open = await userOpenTrades(user.id);
    const rows = await Promise.all(
      open.map(async (s) => {
        const otherId = s.initiatorId === user.id ? s.targetId : s.initiatorId;
        const other = await resolveUsername(client, otherId);
        return `<tr><td><a href="/trade/${esc(s.id)}">Trade with @${esc(other)}</a></td><td class="small muted">${timeAgo(s.createdAt)}</td></tr>`;
      }),
    );
    res.send(
      playerPage(
        'Trade',
        `<h1>🔄 Trades</h1>
         ${flashBanner(req)}
         <div class="panel">
           <h3 style="margin-top:0">Start a trade</h3>
           <p class="small muted">Enter the other player's Discord user ID (they must have used the bot at least once). You each build an offer, 🔒 lock, then ✅ approve — approval is only possible once both sides have locked.</p>
           <form method="post" action="/trade" style="display:flex;gap:6px;flex-wrap:wrap">${csrfField(req)}
             <input type="text" name="target" placeholder="Discord user ID" pattern="\\d{15,21}" required style="padding:9px 12px;border:1px solid #d6d9e0;border-radius:10px">
             <button class="btn" type="submit">Open trade</button>
           </form>
         </div>
         <h2>Your open trades</h2>
         ${rows.length ? `<table><tr><th>Trade</th><th>Opened</th></tr>${rows.join('')}</table>` : '<p class="muted">No open trades.</p>'}`,
        user,
      ),
    );
  });

  router.post('/trade', async (req: Request, res: Response) => {
    const id = requirePlayer(req, res, '/trade');
    if (!id) return;
    const reply = await createWebTradeSession(id, String(req.body.target ?? ''));
    res.redirect(reply.ok && reply.sessionId ? `/trade/${reply.sessionId}` : `/trade?${flash(reply)}`);
  });

  router.get('/trade/:id', async (req: Request, res: Response) => {
    const user = await pageUser(client, req);
    const session = await getTradeSession(String(req.params.id));
    if (!session) {
      res.status(404).send(playerPage('Trade', '<h1>Trade not found</h1><p class="muted">That trade does not exist.</p>', user));
      return;
    }
    const viewerSide = user ? (user.id === session.initiatorId ? 'initiator' : user.id === session.targetId ? 'target' : null) : null;
    const [iName, tName] = await Promise.all([resolveUsername(client, session.initiatorId), resolveUsername(client, session.targetId)]);
    const names: Record<string, string> = { [session.initiatorId]: iName, [session.targetId]: tName };

    const sideBlock = (sideKey: 'initiator' | 'target') => {
      const uid = sideKey === 'initiator' ? session.initiatorId : session.targetId;
      const locked = sideKey === 'initiator' ? session.initiatorLocked : session.targetLocked;
      const approved = sideKey === 'initiator' ? session.initiatorApproved : session.targetApproved;
      const lines =
        session.items
          .filter((i) => i.side === sideKey)
          .map((i) => itemLine(i))
          .filter((l): l is string => l !== null)
          .map((l) => `<li>${esc(deMarkdown(l))}</li>`)
          .join('') || '<li class="muted">(nothing yet)</li>';
      const icon = approved ? '✅' : locked ? '🔒' : '⏳';
      return `<div class="panel" style="flex:1;min-width:260px">
        <h3 style="margin-top:0">${icon} @${esc(names[uid])} <span class="muted small">${approved ? 'approved' : locked ? 'locked' : 'building'}${viewerSide === sideKey ? ' · you' : ''}</span></h3>
        <ul style="margin:0;padding-left:20px">${lines}</ul>
      </div>`;
    };

    // Controls for the viewer's own side, only while the trade is open.
    let controls = '';
    if (viewerSide && session.status === 'open') {
      const myLocked = viewerSide === 'initiator' ? session.initiatorLocked : session.targetLocked;
      const bothLocked = session.initiatorLocked && session.targetLocked;
      const cur = (field: string) => session.items.find((i) => i.side === viewerSide && i.kind === 'currency' && i.currency === field)?.amount ?? '';
      const inp = 'padding:9px 12px;border:1px solid #d6d9e0;border-radius:10px';
      const actionForm = (action: string, inner: string, style = '') =>
        `<form method="post" action="/trade/${esc(session.id)}" style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;${style}">${csrfField(req)}<input type="hidden" name="action" value="${action}">${inner}</form>`;

      const editControls = myLocked
        ? '<p class="muted small">🔒 Your offer is locked — unlock to edit.</p>'
        : `${actionForm('addcard', `<input type="text" name="code" placeholder="Card code" required style="${inp}"><button class="btn ghost" type="submit">🎴 Add card</button>`)}
           ${actionForm('currency', `<input type="number" name="tickets" min="0" value="${cur('tickets')}" placeholder="🎟️" style="${inp};width:90px"><input type="number" name="balance" min="0" value="${cur('balance')}" placeholder="✨" style="${inp};width:90px"><input type="number" name="gems" min="0" value="${cur('gems')}" placeholder="💎" style="${inp};width:90px"><button class="btn ghost" type="submit">💰 Set currency</button>`)}
           ${actionForm('addframe', `<input type="text" name="name" placeholder="Frame name" required style="${inp}"><button class="btn ghost" type="submit">🖼️ Add frame</button>`)}
           ${actionForm('addbanner', `<input type="text" name="name" placeholder="Banner name" required style="${inp}"><button class="btn ghost" type="submit">🏞️ Add banner</button>`)}
           ${actionForm('remove', `<input type="text" name="what" placeholder="Card code / name / tickets…" required style="${inp}"><button class="btn ghost" type="submit">🗑️ Remove</button>`)}`;

      controls = `<div class="panel">
        <h3 style="margin-top:0">Your controls</h3>
        <div style="display:flex;flex-direction:column;gap:10px">${editControls}</div>
        <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:14px">
          ${actionForm('lock', `<button class="btn" type="submit">${myLocked ? '🔓 Unlock offer' : '🔒 Lock offer'}</button>`)}
          ${actionForm('approve', `<button class="btn" type="submit"${bothLocked ? '' : ' disabled'} style="${bothLocked ? '' : 'opacity:.5'}">✅ Approve</button>`)}
          ${actionForm('cancel', '<button class="btn ghost" type="submit" style="color:#c0392b">Cancel trade</button>')}
        </div>
        ${!bothLocked ? '<p class="small muted" style="margin:8px 0 0">Approve unlocks once both sides have locked.</p>' : ''}
      </div>`;
    } else if (session.status !== 'open') {
      const label = { completed: '✅ Trade completed!', cancelled: 'Trade cancelled.', expired: '⌛ Trade expired.', failed: '❌ Trade failed — an item was no longer available.' }[session.status] ?? session.status;
      controls = `<div class="callout${session.status === 'completed' ? '' : ' error'}">${esc(label)}</div>`;
    } else if (!viewerSide) {
      controls = '<p class="muted">This trade is between two other players.</p>';
    }

    res.send(
      playerPage(
        'Trade',
        `<p class="small"><a href="/trade">← Your trades</a></p>
         <h1>🔄 @${esc(iName)} ↔ @${esc(tName)}</h1>
         ${flashBanner(req)}
         <div style="display:flex;gap:14px;flex-wrap:wrap">${sideBlock('initiator')}${sideBlock('target')}</div>
         ${controls}`,
        user,
      ),
    );
  });

  router.post('/trade/:id', async (req: Request, res: Response) => {
    const sessionId = String(req.params.id);
    const id = requirePlayer(req, res, `/trade/${sessionId}`);
    if (!id) return;
    const reply = await webTradeAction(sessionId, id, String(req.body.action ?? '') as WebTradeAction, req.body as Record<string, string>);
    res.redirect(`/trade/${encodeURIComponent(sessionId)}?${flash(reply)}`);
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
          ${user ? `<form method="post" action="/cosmetics/frame/buy">${csrfField(req)}<input type="hidden" name="name" value="${esc(f.slug)}"><button class="btn" type="submit" style="width:100%">Buy 💎 ${f.priceGems}</button></form>` : ''}
        </div>`,
      )
      .join('');

    const bannerCards = allBanners()
      .map(
        (b) => `<div class="panel cos-banner" data-name="${esc(b.name.toLowerCase())}" style="padding:0;overflow:hidden">
          <div style="height:84px;background:linear-gradient(100deg, ${esc(b.colors[0])}, ${esc(b.colors[1])})"></div>
          <div style="padding:12px 16px"><b>${esc(b.name)}</b><span class="muted small" style="float:right">💎 ${b.priceGems}</span>
            ${user ? `<form method="post" action="/cosmetics/banner/buy" style="margin-top:8px">${csrfField(req)}<input type="hidden" name="name" value="${esc(b.slug)}"><button class="btn ghost" type="submit" style="width:100%">Buy &amp; equip 💎 ${b.priceGems}</button></form>` : ''}
          </div>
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
         <p class="muted">Frames, banners, and dyes — bought with 💎 ${GAME.gemName}. Buy right here or in Discord (<code>/shop</code>, <code>/dye buy</code>). Frames and dyes raise a card's <b>Style</b> grade.</p>
         ${flashBanner(req)}
         ${user ? '' : '<p class="small muted"><a href="/auth/discord?next=/cosmetics">Sign in with Discord</a> to buy.</p>'}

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
           ${user ? `<p style="text-align:center"><form method="post" action="/cosmetics/dye/buy" style="display:inline">${csrfField(req)}<button class="btn" type="submit">🎲 Roll a dye — 💎 ${GAME.dyeCostGems}</button></form></p>` : ''}
           <div style="display:flex;gap:10px;flex-wrap:wrap;justify-content:center">${dyeSamples}</div>
         </div>`,
        user,
        COSMETICS_FILTER_SCRIPT,
      ),
    );
  });

  // ---------- Ranked: public ladder + season + instant play ----------
  router.get('/ranked', async (req: Request, res: Response) => {
    const user = await pageUser(client, req);
    const [season, ladder, lastSeason, overview, recentMatches, myCards] = await Promise.all([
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
      poolOverview(),
      prisma.rankedMatch.findMany({ orderBy: { createdAt: 'desc' }, take: 20, select: RECENT_MATCH_SELECT }),
      user
        ? prisma.card.findMany({
            where: { ownerId: user.id, sandboxed: false, durability: { gt: 0 } },
            include: { definition: true },
            orderBy: [{ level: 'desc' }, { createdAt: 'desc' }],
            take: 50,
          })
        : Promise.resolve([]),
    ]);

    // Play panel — matches are instant, so this just picks a card and fights.
    const flash = typeof req.query.msg === 'string' ? req.query.msg.slice(0, 300) : null;
    const eligible = myCards
      .map((c) => ({ card: c, power: computeStats({ ...c, frameSlug: null, hasDye: false }).power }))
      .sort((x, y) => y.power - x.power);
    const playForm = user
      ? eligible.length > 0
        ? `<form method="post" action="/ranked/play" style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-top:10px">
             ${csrfField(req)}
             <select name="code" style="padding:9px 12px;border:1px solid #d6d9e0;border-radius:10px;max-width:100%">
               ${eligible
                 .map(
                   ({ card, power }) =>
                     `<option value="${card.code}">${esc(card.definition.name)} v${card.printNumber}${card.level > 1 ? ` Lv${card.level}` : ''} · Power ${power} · ${card.code}</option>`,
                 )
                 .join('')}
             </select>
             <button class="btn" type="submit">⚔️ Play ranked match</button>
           </form>`
        : '<p class="muted small">No battle-ready cards — grab or repair one first.</p>'
      : '<p class="muted small"><a href="/auth/discord?next=/ranked">Sign in with Discord</a> to play from the web.</p>';

    const livePanel = `
      ${flash ? `<div class="callout">${esc(deMarkdown(flash))}</div>` : ''}
      <div class="panel">
        <h3 style="margin-top:0">⚔️ Play a ranked match</h3>
        <p class="small muted">Matches are instant — you're paired against a snapshot of a similar-rank player from this season's pool. Only your rating moves.</p>
        <div class="stat-row">
          <div class="stat"><b id="q-size">${overview.size}</b><span class="muted small">in this season's pool</span></div>
        </div>
        ${playForm}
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
             ? `<p class="muted"><b>${esc(season.name)}</b> — ends in ~${Math.max(1, Math.ceil((season.endsAt.getTime() - Date.now()) / 86_400_000))} day(s). Play instantly here or with <code>/ranked join</code> in Discord — you're matched against a similar-rank rival from this season's pool. Tiers are relative: roughly the top 1% are 👑 Master, top 10% 💎 Diamond, down to the bottom ~10% 🔘 Unranked.</p>`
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

  // ---------- Ranked: play an instant match from the web ----------
  router.post('/ranked/play', async (req: Request, res: Response) => {
    const id = playerId(req);
    if (!id) {
      res.redirect('/auth/discord?next=/ranked');
      return;
    }
    // Same guards + engine as /ranked join in Discord; resolves immediately.
    const reply = await playRankedMatch(id, String(req.body.code ?? ''), { kind: 'web' });
    // On a real match, jump straight to the replay; otherwise flash the reason.
    res.redirect(reply.matchId ? `/ranked/match/${reply.matchId}` : `/ranked?msg=${encodeURIComponent(deMarkdown(reply.message))}`);
  });

  // ---------- Ranked: live state JSON (feeds the page poller) ----------
  router.get('/api/ranked/state', async (_req: Request, res: Response) => {
    const [overview, recent] = await Promise.all([
      poolOverview(),
      prisma.rankedMatch.findMany({ orderBy: { createdAt: 'desc' }, take: 20, select: RECENT_MATCH_SELECT }),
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
    res.json({ queueSize: overview.size, you: null, recent: recentJson });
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
        const isEq = dbUser.bannerSlug === b.bannerSlug;
        const action = isEq
          ? `<form method="post" action="/cosmetics/banner/unequip">${csrfField(req)}<button class="btn ghost" type="submit">Unequip</button></form>`
          : `<form method="post" action="/cosmetics/banner/equip">${csrfField(req)}<input type="hidden" name="name" value="${esc(b.bannerSlug)}"><button class="btn ghost" type="submit">Equip</button></form>`;
        return `<tr><td>${esc(def?.name ?? b.bannerSlug)}</td><td>${isEq ? '✅ equipped' : '<span class="muted">owned</span>'}</td><td>${action}</td></tr>`;
      })
      .join('');

    // Wishlist editing: remove buttons per entry + an add form over every
    // character definition (the same pool /wishlist add autocompletes over).
    const wishedSlugs = new Set(wishlist.map((w) => w.definition.slug));
    const allDefs = await prisma.cardDefinition.findMany({ orderBy: { name: 'asc' }, select: { slug: true, name: true, series: true } });
    const wishRows = wishlist
      .map(
        (w) => `<tr>
          <td><span class="chip" style="--rar:${rarityColor(w.definition.rarity)}">${rarityInfo(w.definition.rarity).short}</span> ${esc(w.definition.name)}</td>
          <td class="muted small">${esc(w.definition.series)}</td>
          <td><form method="post" action="/wishlist/remove">${csrfField(req)}<input type="hidden" name="slug" value="${esc(w.definition.slug)}"><button class="btn ghost" type="submit">Remove</button></form></td>
        </tr>`,
      )
      .join('');
    const wishAddForm =
      wishlist.length < GAME.wishlistMax
        ? `<form method="post" action="/wishlist/add" style="display:flex;gap:6px;margin-top:10px;flex-wrap:wrap">
             ${csrfField(req)}
             <select name="slug" style="padding:9px 12px;border:1px solid #d6d9e0;border-radius:10px;max-width:100%">
               ${allDefs
                 .filter((d) => !wishedSlugs.has(d.slug))
                 .map((d) => `<option value="${esc(d.slug)}">${esc(d.name)} — ${esc(d.series)}</option>`)
                 .join('')}
             </select>
             <button class="btn ghost" type="submit">🔔 Add to wishlist</button>
           </form>`
        : '<p class="small muted">Wishlist full — remove one to add another.</p>';
    const wishSection = wishlist.length
      ? `<table><tr><th>Character</th><th>Series</th><th></th></tr>${wishRows}</table>${wishAddForm}`
      : `<p class="muted">Track characters to get pinged when they drop.</p>${wishAddForm}`;

    res.send(
      playerPage(
        'Collection',
        `<h1>@${esc(user.username)}</h1>
         ${dbUser.sandboxActive ? '<div class="callout">🧪 You are in <b>sandbox mode</b> — gains here are isolated and wiped on <code>/sandbox off</code>.</div>' : ''}
         ${flashBanner(req)}
         <p><img class="cardimg" src="/img/profile/${user.id}.png?t=${Date.now()}" alt="profile card" width="700"></p>
         <p><form method="post" action="/daily" style="display:inline">${csrfField(req)}<button class="btn" type="submit">🌅 Claim daily</button></form>
            &nbsp;<a class="btn ghost" href="/wish">✨ Wish</a></p>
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
         ${banners.length ? `<table><tr><th>Banner</th><th>Status</th><th></th></tr>${bannerRows}</table>` : '<p class="muted">None yet — buy one in <a href="/cosmetics">Cosmetics</a>.</p>'}

         <h2>Wishlist (${wishlist.length}/${GAME.wishlistMax})</h2>
         ${wishSection}`,
        user,
        ME_FILTER_SCRIPT,
      ),
    );
  });

  // ---------- Card detail ----------
  router.get('/card/:code', async (req: Request, res: Response) => {
    const user = await pageUser(client, req);
    const code = String(req.params.code).toUpperCase();
    const card = await prisma.card.findUnique({ where: { code }, include: { definition: { include: { character: true } }, frame: true, dye: true } });
    if (!card) {
      res.status(404).send(playerPage('Not found', '<h1>Card not found</h1><p class="muted">That code does not exist.</p>', user));
      return;
    }
    const character = card.definition.character;
    const sourceLinksHtml = webSourceLinks(character?.sourceUrl ?? null, character?.seriesUrl ?? null);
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
    const viewerOwns = Boolean(user && card.ownerId === user.id);
    const listing = viewerOwns ? await prisma.marketListing.findUnique({ where: { cardId: card.id } }) : null;
    const [myFrames, myDyes] = viewerOwns
      ? await Promise.all([
          prisma.userFrame.findMany({ where: { userId: card.ownerId!, cardId: null } }),
          prisma.dye.findMany({ where: { ownerId: card.ownerId!, cardId: null }, orderBy: { createdAt: 'desc' }, take: 50 }),
        ])
      : [[], []];
    const sellPanel = viewerOwns
      ? listing
        ? `<div class="panel">
             <h3 style="margin-top:0">🏪 Listed for sale</h3>
             <p>Priced at <b>${listing.price.toLocaleString()} ${esc(marketCurrencyLabel(listing.currency))}</b> · listing <code>${esc(listing.id)}</code>.</p>
             <form method="post" action="/market/cancel">${csrfField(req)}<input type="hidden" name="id" value="${esc(listing.id)}">
               <button class="btn ghost" type="submit">❌ Cancel listing</button>
             </form>
           </div>`
        : card.durability <= 0 || card.sandboxed
          ? ''
          : `<div class="panel">
               <h3 style="margin-top:0">🏷️ Sell this card</h3>
               <form method="post" action="/market/sell" style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">
                 ${csrfField(req)}
                 <input type="hidden" name="code" value="${esc(card.code)}">
                 <input type="number" name="price" placeholder="Price" min="${GAME.marketMinPrice}" max="${GAME.marketMaxPrice}" required
                        style="padding:9px 12px;border:1px solid #d6d9e0;border-radius:10px;width:130px">
                 <select name="currency" style="padding:9px 12px;border:1px solid #d6d9e0;border-radius:10px">
                   <option value="tickets">${esc(GAME.ticketName)}</option>
                   <option value="balance">${esc(GAME.dustName)}</option>
                 </select>
                 <button class="btn" type="submit">List for sale</button>
               </form>
               <p class="small muted" style="margin:8px 0 0">A ${Math.round(GAME.marketFeePct * 100)}% fee is burned on sale. Price ${GAME.marketMinPrice}–${GAME.marketMaxPrice.toLocaleString()}.</p>
             </div>`
      : '';
    const inputCss = 'padding:9px 12px;border:1px solid #d6d9e0;border-radius:10px';
    const frameSlugs = [...new Set(myFrames.map((f) => f.frameSlug))];
    const frameControl = card.frame
      ? `<form method="post" action="/cosmetics/frame/remove">${csrfField(req)}<input type="hidden" name="code" value="${esc(card.code)}"><button class="btn ghost" type="submit">🖼️ Remove frame</button></form>`
      : frameSlugs.length
        ? `<form method="post" action="/cosmetics/frame/apply" style="display:flex;gap:6px">${csrfField(req)}<input type="hidden" name="code" value="${esc(card.code)}">
             <select name="name" style="${inputCss}">${frameSlugs.map((s) => `<option value="${esc(s)}">${esc(frameInfo(s)?.name ?? s)}</option>`).join('')}</select>
             <button class="btn ghost" type="submit">🖼️ Apply frame</button></form>`
        : '';
    const dyeControl = card.dye
      ? `<form method="post" action="/cosmetics/dye/remove">${csrfField(req)}<input type="hidden" name="code" value="${esc(card.code)}"><button class="btn ghost" type="submit">🎨 Remove dye</button></form>`
      : myDyes.length
        ? `<form method="post" action="/cosmetics/dye/apply" style="display:flex;gap:6px">${csrfField(req)}<input type="hidden" name="code" value="${esc(card.code)}">
             <select name="dye" style="${inputCss}">${myDyes.map((d) => `<option value="${d.id}">${esc(dyeLabel(d))} #${d.id}</option>`).join('')}</select>
             <button class="btn ghost" type="submit">🎨 Apply dye</button></form>`
        : '';
    const ownerActions = viewerOwns
      ? `<div class="panel">
           <h3 style="margin-top:0">🛠️ Owner actions</h3>
           <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">
             ${
               card.durability < 100
                 ? `<form method="post" action="/repair">${csrfField(req)}<input type="hidden" name="code" value="${esc(card.code)}"><button class="btn ghost" type="submit">🔧 Repair (${((100 - card.durability) * GAME.repairCostPerPoint).toLocaleString()} ${esc(GAME.dustName)})</button></form>`
                 : ''
             }
             ${
               nextCondition(card.condition)
                 ? `<form method="post" action="/upgrade">${csrfField(req)}<input type="hidden" name="code" value="${esc(card.code)}"><button class="btn ghost" type="submit">✨ Upgrade to ${esc(conditionInfo(nextCondition(card.condition)!).label)} (${(GAME.upgradeCost[nextCondition(card.condition)!] ?? 0).toLocaleString()} ${esc(GAME.dustName)})</button></form>`
                 : ''
             }
             ${frameControl}
             ${dyeControl}
             ${
               !listing
                 ? `<form method="post" action="/burn">${csrfField(req)}<input type="hidden" name="code" value="${esc(card.code)}"><button class="btn ghost" type="submit" style="color:#c0392b">🔥 Burn</button></form>`
                 : ''
             }
           </div>
         </div>`
      : '';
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
         <p class="muted">${esc(card.definition.series)} · code <code>${card.code}</code>${
           character ? ` · <a href="/character/${esc(character.slug)}">📇 Character page</a>` : ''
         }${sourceLinksHtml ? ` · ${sourceLinksHtml}` : ''}</p>
         ${flashBanner(req)}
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
         ${sellPanel}
         ${ownerActions}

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

  // Character aggregate page — the web twin of Discord's /lookup: per-rarity
  // minted/burnt/circulation counts, wishlist total, and the owners of each
  // version, grouped by rarity variant.
  router.get('/character/:slug', async (req: Request, res: Response) => {
    const user = await pageUser(client, req);
    const slug = String(req.params.slug).toLowerCase();
    const character = await prisma.character.findUnique({ where: { slug }, include: { definitions: true } });
    if (!character) {
      res.status(404).send(playerPage('Not found', '<h1>Character not found</h1><p class="muted">No character with that slug.</p>', user));
      return;
    }
    const ladder = Object.keys(RARITIES);
    const defs = character.definitions.slice().sort((a, b) => ladder.indexOf(a.rarity) - ladder.indexOf(b.rarity));
    const defIds = defs.map((d) => d.id);
    const [liveCounts, wishTotal, owners] = await Promise.all([
      Promise.all(defs.map((d) => prisma.card.count({ where: { definitionId: d.id, sandboxed: false } }))),
      defIds.length ? prisma.wishlist.count({ where: { definitionId: { in: defIds } } }) : Promise.resolve(0),
      defIds.length
        ? prisma.card.findMany({
            where: { definitionId: { in: defIds }, sandboxed: false },
            orderBy: [{ definitionId: 'asc' }, { printNumber: 'asc' }],
            take: 60, // cap username resolution — resolveUsername hits Discord REST per owner
            include: { definition: true },
          })
        : Promise.resolve([]),
    ]);
    const ownerNames = await Promise.all(owners.map((c) => (c.ownerId ? resolveUsername(client, c.ownerId) : Promise.resolve(null))));
    const links = webSourceLinks(character.sourceUrl, character.seriesUrl);
    const showcase = [...defs].reverse()[0]; // highest rarity present

    const variantCards = defs
      .map((d, i) => {
        const ri = rarityInfo(d.rarity);
        return `<div class="panel" style="display:inline-block;width:200px;vertical-align:top;margin:6px">
            <img class="cardimg" src="/img/def/${esc(d.slug)}.png" alt="${esc(d.name)}" width="180" style="border-radius:10px">
            <p style="margin:8px 0 2px"><span class="chip" style="--rar:${rarityColor(d.rarity)}">${ri.short}</span></p>
            <p class="small muted" style="margin:2px 0">🖨️ ${d.totalPrints} minted · 🔥 ${d.burnedCount} burnt · 🎴 ${liveCounts[i]} live</p>
          </div>`;
      })
      .join('');

    const ownerRows = owners
      .map((c, i) => {
        const ri = rarityInfo(c.definition.rarity);
        const who = c.ownerId ? `@${esc(ownerNames[i] ?? c.ownerId)}` : '<span class="muted">unowned</span>';
        return `<tr><td>v${c.printNumber}</td><td><span class="chip" style="--rar:${rarityColor(c.definition.rarity)}">${ri.short}</span></td>
                <td>${who}</td><td><a href="/card/${c.code}"><code>${c.code}</code></a></td></tr>`;
      })
      .join('');

    res.send(
      playerPage(
        character.name,
        `<h1>${esc(character.name)}${showcase ? ` <span class="chip" style="--rar:${rarityColor(showcase.rarity)}">${rarityInfo(showcase.rarity).short}</span>` : ''}</h1>
         <p class="muted">${esc(character.series)}${links ? ` · ${links}` : ''}</p>
         <p class="muted">💜 ${wishTotal} wishlist${wishTotal === 1 ? '' : 's'} · ${defs.length} rarity variant${defs.length === 1 ? '' : 's'}</p>
         <div>${variantCards || '<p class="muted">No card variants yet.</p>'}</div>
         <h2>👥 Owners of each version${owners.length >= 60 ? ' (first 60 — use /lookup in Discord to page through all)' : ` (${owners.length})`}</h2>
         ${
           ownerRows
             ? `<table><tr><th>Version</th><th>Rarity</th><th>Owner</th><th>Code</th></tr>${ownerRows}</table>`
             : '<p class="muted">No copies in circulation.</p>'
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
          <p class="muted">v${card.printNumber} · ${cond.stars} ${cond.label}${
            card.claimMs !== null ? ` · ⚡ picked in ${(card.claimMs / 1000).toFixed(2)}s → Swiftness ${swiftnessGrade(card.claimMs)}` : ''
          } · <a href="/card/${card.code}">details</a></p>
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
           <form method="post" action="/wish">${csrfField(req)}<button class="btn big" type="submit">✨ Wish (${GAME.pullCostTickets} 🎟️)</button></form>
         </div>
         ${result}
         <p class="small muted" style="text-align:center">Rates: ${(Object.keys(RARITIES) as Rarity[]).map((k) => `${RARITIES[k].short} ${RARITIES[k].weight}%`).join(' · ')} — same engine as /pull in Discord.</p>`,
        user,
      ),
    );
  });

  // Start a wish: charge the ticket, roll 3, and render the pick-one page. The
  // pick timer starts now (session.shownAt) and is measured server-side when the
  // pick POST lands, so Swiftness can't be spoofed by the client.
  router.post('/wish', async (req: Request, res: Response) => {
    const id = playerId(req);
    if (!id) {
      res.redirect('/auth/discord?next=/wish');
      return;
    }
    const start = await startWish(id);
    if (!start.ok) {
      res.redirect('/wish?error=tickets');
      return;
    }
    const user = await pageUser(client, req);
    const cards = start.defs
      .map(
        (d, i) =>
          `<div class="panel" style="display:inline-block;width:210px;vertical-align:top;margin:8px;text-align:center">
             <img class="cardimg" src="/img/def/${esc(d.slug)}.png" alt="${esc(d.name)}" width="190" style="border-radius:10px">
             <p style="margin:8px 0 6px"><b>${esc(d.name)}</b> <span class="chip" style="--rar:${rarityColor(d.rarity)}">${rarityInfo(d.rarity).short}</span></p>
             <form method="post" action="/wish/pick">${csrfField(req)}<input type="hidden" name="s" value="${esc(start.sessionId)}"><input type="hidden" name="slot" value="${i}"><button class="btn" type="submit">Pick this ✨</button></form>
           </div>`,
      )
      .join('');
    res.send(
      playerPage(
        'Wish — pick one',
        `<div style="text-align:center">
           <h1>✨ Pick 1 of ${start.defs.length}</h1>
           <p class="muted">Pick <b>fast</b> — the sooner you choose, the higher this card's <b>Swiftness</b>
             (under 0.5s = S, which powers its stats and ranked strength). The timer started when this page loaded.</p>
           <div>${cards}</div>
         </div>`,
        user,
      ),
    );
  });

  router.post('/wish/pick', async (req: Request, res: Response) => {
    const clickAt = Date.now();
    const id = playerId(req);
    if (!id) {
      res.redirect('/auth/discord?next=/wish');
      return;
    }
    const session = await prisma.wishSession.findUnique({ where: { id: String(req.body.s ?? '') } });
    if (!session || session.userId !== id || session.claimed) {
      res.redirect('/wish');
      return;
    }
    const result = await pickWishCard(session, Number.parseInt(String(req.body.slot ?? ''), 10), clickAt);
    res.redirect(result.ok ? `/wish?just=${result.card.code}` : '/wish');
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

  // Card-definition preview: renders a character straight from its definition
  // (v1, mint, default rarity frame) — no minted Card needed. Used by the admin
  // importer and any "here's what this character's card looks like" surface.
  router.get('/img/def/:slug.png', async (req: Request, res: Response) => {
    const slug = String(req.params.slug);
    const def = await prisma.cardDefinition.findUnique({ where: { slug } });
    if (!def) {
      res.status(404).end();
      return;
    }
    // Fold the art file's mtime into the key so a re-import (new portrait for
    // the same slug) serves fresh art instead of a stale cached render.
    let mtime = 0;
    for (const ext of ['.png', '.jpg', '.jpeg', '.webp']) {
      const file = path.join(process.cwd(), 'assets', 'cards', slug + ext);
      if (fs.existsSync(file)) {
        mtime = fs.statSync(file).mtimeMs;
        break;
      }
    }
    const key = `def|${slug}|${def.rarity}|${mtime}`;
    let buffer = imageCache.get(key);
    if (!buffer) {
      buffer = cachePut(
        key,
        await renderCard({ slug: def.slug, name: def.name, series: def.series, rarity: def.rarity, printNumber: 1, condition: 'mint' }),
      );
    }
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=60');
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
