// Admin panel — mounted at /admin by src/web/server.ts. Access requires a
// Discord session whose account is on BOT_ADMINS (re-checked every request),
// or the optional break-glass secret login.
//
// Features: per-user sandbox eligibility, give/take currencies, gift/remove
// cards, and the ban list.
import express, { Request, Response, Router } from 'express';
import { isBotAdmin, isSuperAdmin, panelConfig } from '../config';
import { computeAltFlags } from '../lib/altDetection';
import { buildGallery, CandidateSource, commitCharacter, CommitCharacterInput, downloadImage, searchCharacterCandidates, slugify } from '../lib/characterImport';
import { IMPORT_SOURCES, isImportSourceKey } from '../lib/importSources';
import { registerCharacterInDb } from '../lib/characterRegistry';
import { logAdminAction } from '../lib/adminAudit';
import { backupFilePath, backupNow, listBackups, TIERS } from '../lib/backup';
import { backupConfig, backupS3Enabled } from '../config';
import { renderCard, renderDropRow } from '../lib/render';
import { GAME } from '../lib/constants';
import { prisma } from '../lib/db';
import { marketCurrencyLabel } from '../lib/market';
import { marginWord, playerMatchHistory } from '../lib/matchmaking';
import { mintCard } from '../lib/mint';
import { isProvisional, rankFor } from '../lib/rank';
import { currentRankedSeason, describeBundle, parseSeasonSchedule } from '../lib/rankedSeason';
import { RARITIES, rarityInfo } from '../lib/rarity';
import { setSandboxEligibility } from '../lib/sandbox';
import { banUser, unbanUser } from '../lib/settings';
import { itemLine } from '../lib/tradeSession';
import {
  cancelBatch,
  createBatch,
  formatInstant,
  getBatch,
  listBatches,
  parseScheduleInput,
  queueCardToBatch,
  releaseBatchNow,
  removeCardFromBatch,
  renameBatch,
  ScheduleTz,
  setAnnounceChannel,
  scheduleBatch,
  renderStagedCard,
} from '../lib/releaseQueue';
import { authedIdentity, csrfField, LEGACY_IDENTITY, oauthConfigured, verifyCsrf } from '../web/auth';
import { FONT_LINKS, THEME_CSS } from '../web/theme';

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Same "Stardust Void" theme as the player site (src/web/theme.ts) — the admin
// panel is the same product, just behind the BOT_ADMINS gate.
function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Meliora Admin</title>${FONT_LINKS}<style>${THEME_CSS}</style></head><body>
<nav><div class="inner">
  <a class="brand" href="/admin"><span class="star">✦</span> Meliora TCG</a>
  <span class="admin-tag">ADMIN</span>
  <a class="link" href="/admin/import">Import</a>
  <a class="link" href="/admin/queue">Release queue</a>
  <a class="link" href="/admin/trades">Trades</a>
  <a class="link" href="/admin/flags">Flags</a>
  <a class="link" href="/admin/ranked">Ranked</a>
  <a class="link" href="/admin/market">Market</a>
  <a class="link" href="/admin/backups">Backups</a>
  <span class="spacer"></span>
  <a class="link" href="/">Player site</a>
</div></nav>
<main>${body}</main></body></html>`;
}

function loginPage(error = ''): string {
  const discord = oauthConfigured()
    ? `<p><a href="/auth/discord?next=/admin"><button type="button" style="background:#5865f2;font-size:1rem;padding:12px 20px">Log in with Discord</button></a></p>
       <p class="muted">Only Discord accounts on the BOT_ADMINS list are granted access.</p>`
    : `<p class="muted">💡 Discord login is not configured — set DISCORD_CLIENT_SECRET in .env.</p>`;
  const fallback = panelConfig.secret
    ? `<hr style="border-color:#2c2f3a"><form method="post" action="/login">
         <input type="password" name="secret" placeholder="Fallback secret" style="width:240px">
         <button type="submit">Enter</button></form>
       <p class="muted">Break-glass login (ADMIN_PANEL_SECRET).</p>`
    : '';
  return page(
    'Admin Login',
    `<div class="card"><h2 style="margin-top:0">Sign in</h2>
     ${error ? `<p style="color:#e8425a">${esc(error)}</p>` : ''}${discord}${fallback}</div>`,
  );
}

export function adminRouter(): Router {
  const router = express.Router();

  // Gate every admin route: Discord session on BOT_ADMINS, or legacy secret
  router.use((req: Request, res: Response, next) => {
    const identity = authedIdentity(req);
    if (!identity) {
      res.send(loginPage());
      return;
    }
    if (identity !== LEGACY_IDENTITY && !isBotAdmin(identity)) {
      res.status(403).send(loginPage(`Account ${identity} is not on the BOT_ADMINS list.`));
      return;
    }
    next();
  });

  // Every state-changing POST must carry a valid CSRF token (csrfField() emits
  // it into each form) — same guard as the player site.
  router.use((req: Request, res: Response, next) => {
    if (req.method !== 'POST') return next();
    if (!verifyCsrf(req)) {
      res.status(403).send(page('Blocked', '<div class="card"><b style="color:#e8425a">Request blocked</b><p class="muted">Your session token was missing or stale — go back and try again.</p></div>'));
      return;
    }
    next();
  });

  router.get('/', async (req: Request, res: Response) => {
    const identity = authedIdentity(req);
    const whoami =
      identity === LEGACY_IDENTITY
        ? 'Signed in with the fallback secret'
        : `Signed in via Discord as <code>${esc(identity ?? '')}</code>`;
    const [users, cards, clans, bans, testers, openBatches] = await Promise.all([
      prisma.user.count(),
      prisma.card.count(),
      prisma.clan.count(),
      prisma.bannedUser.findMany({ orderBy: { createdAt: 'desc' } }),
      prisma.user.findMany({ where: { sandbox: true }, select: { id: true, sandboxActive: true } }),
      prisma.releaseBatch.count({ where: { status: { in: ['pending', 'scheduled'] } } }),
    ]);

    const banRows = bans
      .map(
        (b) =>
          `<tr><td><code>${esc(b.userId)}</code></td><td>${esc(b.reason ?? '—')}</td>
           <td><form class="inline" method="post" action="/admin/unban">${csrfField(req)}<input type="hidden" name="id" value="${esc(b.userId)}"><button class="ok">Unban</button></form></td></tr>`,
      )
      .join('');

    const testerRows = testers
      .map(
        (t) =>
          `<tr><td><a href="/admin/user?id=${esc(t.id)}"><code>${esc(t.id)}</code></a></td>
           <td><span class="pill ${t.sandboxActive ? 'on' : 'off'}">${t.sandboxActive ? 'IN SANDBOX' : 'idle'}</span></td>
           <td><form class="inline" method="post" action="/admin/user/sandbox">${csrfField(req)}<input type="hidden" name="id" value="${esc(t.id)}"><input type="hidden" name="state" value="off"><input type="hidden" name="back" value="/"><button class="danger">Revoke</button></form></td></tr>`,
      )
      .join('');

    res.send(
      page(
        'Dashboard',
        `<p class="muted">${whoami} · <a href="/logout">Log out</a> · <a href="/">Player site</a></p>
         <div class="card"><b>${users}</b> users · <b>${cards}</b> cards minted · <b>${clans}</b> clans ·
           <a href="/admin/import">🎴 Import character</a> · <a href="/admin/queue">📦 Release queue${openBatches ? ` (${openBatches} open)` : ''}</a> · <a href="/admin/trades">🔄 Trade history</a> · <a href="/admin/flags">🚩 Alt-account flags</a> · <a href="/admin/ranked">🏟️ Ranked</a> · <a href="/admin/market">🏪 Market</a> · <a href="/admin/backups">💾 Backups</a>
           ${identity && (identity === LEGACY_IDENTITY || isSuperAdmin(identity)) ? ' · <a href="/admin/audit-log">🔒 Audit log</a>' : ''}</div>

         <div class="card"><h2 style="margin-top:0">🧪 Sandbox testers (${testers.length})</h2>
           <p class="muted">Eligible testers toggle the sandbox themselves with /sandbox on|off. Inside it: no cooldowns, isolated progress (wiped on exit), real cards read-only, no trades or clan changes. Revoking eligibility force-exits their session.</p>
           <form method="post" action="/admin/user/sandbox">${csrfField(req)}
             <input name="id" placeholder="Discord user ID" style="width:230px">
             <input type="hidden" name="state" value="on"><input type="hidden" name="back" value="/">
             <button class="ok">Grant eligibility</button></form>
           ${testers.length ? `<table><tr><th>User ID</th><th>Status</th><th></th></tr>${testerRows}</table>` : ''}</div>

         <div class="card"><h2 style="margin-top:0">👤 Manage a user</h2>
           <form method="get" action="/admin/user"><input name="id" placeholder="Discord user ID" style="width:280px"><button>Open</button></form></div>

         <div class="card"><h2 style="margin-top:0">🚫 Ban list (${bans.length})</h2>
           <form method="post" action="/admin/ban">${csrfField(req)}
             <input name="id" placeholder="Discord user ID" style="width:230px">
             <input name="reason" placeholder="Reason (optional)" style="width:260px">
             <button class="danger">Ban</button></form>
           ${bans.length ? `<table><tr><th>User ID</th><th>Reason</th><th></th></tr>${banRows}</table>` : '<p class="muted">No banned users.</p>'}</div>`,
      ),
    );
  });

  const TRADES_PER_PAGE = 25;
  router.get('/trades', async (req: Request, res: Response) => {
    const pageNum = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1);
    const [total, sessions] = await Promise.all([
      prisma.tradeSession.count({ where: { status: 'completed' } }),
      prisma.tradeSession.findMany({
        where: { status: 'completed' },
        orderBy: { completedAt: 'desc' },
        skip: (pageNum - 1) * TRADES_PER_PAGE,
        take: TRADES_PER_PAGE,
        include: { items: { include: { card: { include: { definition: true } }, frame: true } } },
      }),
    ]);
    const totalPages = Math.max(1, Math.ceil(total / TRADES_PER_PAGE));

    const plain = (line: string | null) => (line ? esc(line.replace(/\*\*/g, '')) : '');
    const rows = sessions
      .map((s) => {
        const initiatorLines = s.items.filter((i) => i.side === 'initiator').map(itemLine).map(plain).filter(Boolean);
        const targetLines = s.items.filter((i) => i.side === 'target').map(itemLine).map(plain).filter(Boolean);
        return `<tr>
          <td class="small muted">${s.completedAt ? s.completedAt.toLocaleString() : '—'}</td>
          <td><a href="/admin/user?id=${esc(s.initiatorId)}"><code>${esc(s.initiatorId)}</code></a><br>
              <span class="small muted">gave (~${s.initiatorValue.toLocaleString()} pts)</span><br>
              ${initiatorLines.join('<br>') || '<span class="muted">nothing</span>'}</td>
          <td><a href="/admin/user?id=${esc(s.targetId)}"><code>${esc(s.targetId)}</code></a><br>
              <span class="small muted">gave (~${s.targetValue.toLocaleString()} pts)</span><br>
              ${targetLines.join('<br>') || '<span class="muted">nothing</span>'}</td>
        </tr>`;
      })
      .join('');

    const pager = `<p class="small muted">
      ${pageNum > 1 ? `<a href="/admin/trades?page=${pageNum - 1}">← Newer</a>` : ''}
      Page ${pageNum} / ${totalPages} (${total} completed trades)
      ${pageNum < totalPages ? `<a href="/admin/trades?page=${pageNum + 1}">Older →</a>` : ''}
    </p>`;

    res.send(
      page(
        'Trade History',
        `<p><a href="/admin">← Dashboard</a></p>
         <h1>🔄 Trade History</h1>
         <p class="muted">Every completed trade — cards, currency, frames, and banners on both sides. Point values are a heuristic for spotting outliers, not real economic worth. See also <a href="/admin/flags">🚩 Alt-account flags</a>.</p>
         ${pager}
         ${total > 0 ? `<table><tr><th>When</th><th>Initiator gave</th><th>Target gave</th></tr>${rows}</table>` : '<p class="muted">No completed trades yet.</p>'}
         ${pager}`,
      ),
    );
  });

  router.get('/flags', async (_req: Request, res: Response) => {
    const flags = await computeAltFlags();
    const severityPill = (sev: string) =>
      `<span class="pill ${sev === 'high' ? 'danger' : sev === 'medium' ? '' : 'off'}" style="${sev === 'high' ? 'background:#e8425a' : sev === 'medium' ? 'background:#f39c12;color:#14151a' : ''}">${sev.toUpperCase()}</span>`;

    const rows = flags
      .map((f) => {
        const related = f.relatedUserIds.map((id) => `<a href="/admin/user?id=${esc(id)}"><code>${esc(id)}</code></a>`).join(', ');
        return `<tr>
          <td>${severityPill(f.severity)}</td>
          <td>${f.type === 'lopsided_pair' ? 'One-way giving' : 'Fan-in (possible farm)'}</td>
          <td><a href="/admin/user?id=${esc(f.primaryUserId)}"><code>${esc(f.primaryUserId)}</code></a></td>
          <td>${related}</td>
          <td>${esc(f.detail)}</td>
        </tr>`;
      })
      .join('');

    res.send(
      page(
        'Alt-Account Flags',
        `<p><a href="/admin">← Dashboard</a></p>
         <h1>🚩 Alt-Account Flags</h1>
         <p class="muted">Heuristic leads computed from completed trade value flow — <b>not proof</b>, just patterns worth a human look.
           <b>One-way giving</b>: an account has repeatedly handed another far more value than it got back.
           <b>Fan-in</b>: several different accounts each show that same one-way pattern toward a single receiver (a possible alt farm feeding one "main"). Thresholds live in <code>src/lib/constants.ts</code>.</p>
         ${
           flags.length > 0
             ? `<table><tr><th>Severity</th><th>Pattern</th><th>Primary account</th><th>Related accounts</th><th>Detail</th></tr>${rows}</table>`
             : '<p class="muted">No flags right now — either trading is healthy or there isn\'t enough trade history yet.</p>'
         }`,
      ),
    );
  });

  // Ranked oversight: the one place the HIDDEN MMR is shown in the clear —
  // ladder with raw ratings, full match log, live matchmaker tuning state.
  router.get('/ranked', async (_req: Request, res: Response) => {
    const [season, config, thresholds, ladder, matches, pastSeasons] = await Promise.all([
      currentRankedSeason(),
      prisma.matchmakingConfig.findUnique({ where: { id: 1 } }),
      prisma.rankThresholds.findUnique({ where: { id: 1 } }),
      prisma.user.findMany({
        where: { rankedMatches: { gte: 1 } },
        orderBy: [{ mmr: 'desc' }, { rankedWins: 'desc' }],
        take: 50,
      }),
      prisma.rankedMatch.findMany({ orderBy: { createdAt: 'desc' }, take: 50 }),
      prisma.rankedSeason.findMany({
        where: { finalized: true },
        orderBy: { number: 'desc' },
        take: 5,
        include: { results: { orderBy: { rank: 'asc' }, take: 3 } },
      }),
    ]);

    const schedule = season ? parseSeasonSchedule(season) : null;
    const seasonCard = season
      ? `<div class="card"><h2 style="margin-top:0">🗓️ ${esc(season.name)} (season ${season.number})</h2>
         <p>Ends <b>${season.endsAt.toLocaleString()}</b> · started ${season.startsAt.toLocaleString()}</p>
         ${
           schedule
             ? `<p class="muted">Rewards (snapshotted at open — edit <code>data/rankedSeasons.json</code> to change FUTURE seasons; min ${schedule.minMatches} matches to qualify):<br>
                Placements: ${[...schedule.placementRewards].sort((a, b) => a.upTo - b.upTo).map((p) => `top ${p.upTo} → ${describeBundle(p)}`).join(' · ')}<br>
                Tiers: ${Object.entries(schedule.tierRewards).map(([t, r]) => `${esc(t)} → ${describeBundle(r)}`).join(' · ')}</p>`
             : ''
         }</div>`
      : '<div class="card"><p class="muted">No open season — the ticker opens one within a minute of shard 0 starting.</p></div>';

    const configCard = `<div class="card"><h2 style="margin-top:0">🤖 Matchmaker self-tuning</h2>
      ${
        config
          ? `<p>Ghost search window: <b>${config.baseWindow}</b> · K-factor: <b>${config.kFactor}</b><br>
             <span class="muted">Last tuned ${config.tunedAt.toLocaleString()} (at ${config.matchesAtLastTune} total matches; re-tunes every ${GAME.mmTuneEveryMatches}). Starting values live in constants.ts (mmBaseWindow/rankedKBase); hard bounds in lib/matchmaking.ts.</span></p>`
          : '<p class="muted">Not initialized yet — created on the first ranked match.</p>'
      }
      ${
        thresholds
          ? `<p class="muted">Learned tier cutoffs (from ${thresholds.sampleSize} ranked players, updated ${thresholds.updatedAt.toLocaleString()}):<br>
             🟤 Bronze ≥ ${thresholds.bronze} · ⚪ Silver ≥ ${thresholds.silver} · 🟡 Gold ≥ ${thresholds.gold} · 🔷 Plat ≥ ${thresholds.platinum} · 💎 Diamond ≥ ${thresholds.diamond} · 👑 Master ≥ ${thresholds.master} <span class="muted">(below Bronze = Unranked)</span></p>`
          : '<p class="muted">Tier cutoffs not learned yet — using seed values until enough ranked players exist.</p>'
      }</div>`;

    const ladderRows = ladder
      .map((u, i) => {
        const tier = rankFor(u.mmr);
        return `<tr><td>#${i + 1}</td><td><a href="/admin/user?id=${esc(u.id)}"><code>${esc(u.id)}</code></a></td>
          <td>${tier.emoji} ${tier.name}${isProvisional(u.rankedMatches) ? ' <span class="muted">(prov.)</span>' : ''}</td>
          <td><b>${u.mmr}</b></td><td>${u.peakMmr}</td><td>${u.rankedWins}W–${u.rankedLosses}L (${u.rankedMatches})</td></tr>`;
      })
      .join('');

    const matchRows = matches
      .map((m) => {
        const winnerIsA = m.winnerId === m.aId;
        const side = (id: string, mmr: number, won: boolean) =>
          `<a href="/admin/user?id=${esc(id)}"><code>${esc(id)}</code></a> (${mmr})${won ? ' 🏆' : ''}`;
        return `<tr><td class="muted">${m.createdAt.toLocaleString()}</td>
          <td>${side(m.aId, m.aMmr, winnerIsA)}<br>${side(m.bId, m.bMmr, !winnerIsA)}</td>
          <td>±${m.mmrDelta}</td><td>${Math.round(m.marginPct * 100)}% (${marginWord(m.marginPct)})</td>
          <td>${m.waitSecA}s / ${m.waitSecB}s</td><td>${m.windowUsed}</td></tr>`;
      })
      .join('');

    const pastRows = pastSeasons
      .map(
        (s) =>
          `<tr><td>${s.number}</td><td>${esc(s.name)}</td><td>${s.endsAt.toLocaleDateString()}</td>
           <td>${s.results.map((r) => `#${r.rank} <a href="/admin/user?id=${esc(r.userId)}"><code>${esc(r.userId)}</code></a> (${r.mmr}, ${r.wins}W–${r.losses}L)`).join('<br>') || '<span class="muted">no qualifiers</span>'}</td></tr>`,
      )
      .join('');

    res.send(
      page(
        'Ranked',
        `<p><a href="/admin">← Dashboard</a></p>
         <h1>🏟️ Ranked oversight</h1>
         <p class="muted">Raw hidden MMR is visible here and nowhere else — players only ever see tiers.</p>
         ${seasonCard}
         ${configCard}
         <div class="card"><h2 style="margin-top:0">📊 Ladder (top ${ladder.length}, by hidden MMR)</h2>
           ${ladder.length ? `<table><tr><th>#</th><th>User</th><th>Tier</th><th>MMR</th><th>Peak</th><th>Record</th></tr>${ladderRows}</table>` : '<p class="muted">No ranked players yet.</p>'}</div>
         <div class="card"><h2 style="margin-top:0">⚔️ Recent matches (last ${matches.length})</h2>
           ${matches.length ? `<table><tr><th>When</th><th>Players (MMR before)</th><th>Δ</th><th>Margin</th><th>Waits</th><th>Window</th></tr>${matchRows}</table>` : '<p class="muted">No matches yet.</p>'}</div>
         <div class="card"><h2 style="margin-top:0">🏆 Past seasons</h2>
           ${pastSeasons.length ? `<table><tr><th>#</th><th>Name</th><th>Ended</th><th>Podium (final MMR)</th></tr>${pastRows}</table>` : '<p class="muted">No finalized seasons yet.</p>'}</div>`,
      ),
    );
  });

  router.post('/user/sandbox', async (req: Request, res: Response) => {
    const id = String(req.body.id ?? '').trim();
    const state = req.body.state === 'on';
    if (/^\d{15,21}$/.test(id)) {
      await setSandboxEligibility(id, state);
      await logAdminAction(authedIdentity(req) ?? 'unknown', 'sandbox.eligibility', `set to ${state ? 'ON' : 'OFF'}`, id);
    }
    res.redirect(String(req.body.back ?? '') === '/' ? '/admin' : `/admin/user?id=${id}`);
  });

  router.post('/ban', async (req: Request, res: Response) => {
    const id = String(req.body.id ?? '').trim();
    const reason = String(req.body.reason ?? '').trim() || undefined;
    if (/^\d{15,21}$/.test(id)) {
      await banUser(id, reason);
      await logAdminAction(authedIdentity(req) ?? 'unknown', 'ban', reason ? `reason: ${reason}` : '(no reason given)', id);
    }
    res.redirect('/admin');
  });

  router.post('/unban', async (req: Request, res: Response) => {
    const id = String(req.body.id ?? '').trim();
    await unbanUser(id);
    await logAdminAction(authedIdentity(req) ?? 'unknown', 'unban', '', id);
    res.redirect('/admin');
  });

  router.get('/user', async (req: Request, res: Response) => {
    const id = String(req.query.id ?? '').trim();
    if (!/^\d{15,21}$/.test(id)) {
      res.redirect('/admin');
      return;
    }
    const user = await prisma.user.upsert({ where: { id }, update: {}, create: { id } });
    const [cards, definitions, banned, rankedHistory] = await Promise.all([
      prisma.card.findMany({
        where: { ownerId: id },
        include: { definition: true },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
      prisma.cardDefinition.findMany({ orderBy: { name: 'asc' } }),
      prisma.bannedUser.findUnique({ where: { userId: id } }),
      playerMatchHistory(id, 15),
    ]);

    const cardRows = cards
      .map(
        (c) =>
          `<tr><td><code>${esc(c.code)}</code></td><td>${esc(c.definition.name)}${c.sandboxed ? ' 🧪' : ''}${c.morph ? ' 🌈' : ''}</td>
           <td>${rarityInfo(c.definition.rarity).short}</td><td>v${c.printNumber}</td><td>Lv${c.level}</td>
           <td><form class="inline" method="post" action="/admin/card/remove">${csrfField(req)}<input type="hidden" name="code" value="${esc(c.code)}"><input type="hidden" name="back" value="${esc(id)}"><button class="danger">Remove</button></form></td></tr>`,
      )
      .join('');
    const options = definitions
      .map((d) => `<option value="${esc(d.slug)}">${esc(d.name)} (${rarityInfo(d.rarity).short})</option>`)
      .join('');

    res.send(
      page(
        `User ${id}`,
        `<p><a href="/admin">← Dashboard</a></p>
         <div class="card"><h2 style="margin-top:0">👤 <code>${esc(id)}</code> ${banned ? '<span class="pill danger" style="background:#e8425a">BANNED</span>' : ''}
           <span class="pill ${user.sandbox ? 'on' : 'off'}">SANDBOX ${user.sandbox ? (user.sandboxActive ? 'ACTIVE' : 'ELIGIBLE') : 'OFF'}</span></h2>
           ${GAME.ticketSymbol} <b>${user.tickets.toLocaleString()}</b> ${GAME.ticketName} ·
           ${GAME.dustSymbol} <b>${user.balance.toLocaleString()}</b> ${GAME.dustName} ·
           ${GAME.gemSymbol} <b>${user.gems.toLocaleString()}</b> ${GAME.gemName}
           <form class="inline" method="post" action="/admin/user/sandbox" style="margin-left:12px">${csrfField(req)}
             <input type="hidden" name="id" value="${esc(id)}"><input type="hidden" name="state" value="${user.sandbox ? 'off' : 'on'}">
             <button class="${user.sandbox ? 'danger' : 'ok'}">${user.sandbox ? 'Revoke sandbox eligibility' : 'Grant sandbox eligibility'}</button></form></div>

         <div class="card"><h2 style="margin-top:0">🏟️ Ranked (hidden MMR in the clear)</h2>
           <p>${rankFor(user.mmr).emoji} <b>${rankFor(user.mmr).name}</b> · MMR <b>${user.mmr}</b> (peak ${user.peakMmr})
              · ${user.rankedWins}W–${user.rankedLosses}L over ${user.rankedMatches} match(es)
              ${isProvisional(user.rankedMatches) ? '<span class="pill off">CALIBRATING</span>' : ''}
              · <a href="/admin/ranked">ladder & match log</a></p>
           ${
             rankedHistory.length
               ? `<table><tr><th>Result</th><th>Opponent</th><th>MMR own (opp)</th><th>Δ</th><th>Margin</th><th>When</th></tr>
                  ${rankedHistory
                    .map(
                      (r) =>
                        `<tr><td>${r.won ? '🏆 Win' : 'Loss'}</td>
                         <td><a href="/admin/user?id=${esc(r.opponentId)}"><code>${esc(r.opponentId)}</code></a></td>
                         <td>${r.myMmr} (${r.oppMmr})</td><td>${r.won ? '+' : '−'}${r.mmrDelta}</td>
                         <td>${marginWord(r.marginPct)}</td><td class="muted">${r.createdAt.toLocaleString()}</td></tr>`,
                    )
                    .join('')}</table>`
               : '<p class="muted">No ranked matches.</p>'
           }</div>

         <div class="card"><h2 style="margin-top:0">💰 Give / take currency</h2>
           <form method="post" action="/admin/user/currency">${csrfField(req)}
             <input type="hidden" name="id" value="${esc(id)}">
             <select name="currency"><option value="tickets">${GAME.ticketName}</option><option value="dust">${GAME.dustName}</option><option value="gems">${GAME.gemName}</option></select>
             <input type="number" name="amount" min="1" value="100" style="width:120px">
             <button class="ok" name="action" value="give">Give</button>
             <button class="danger" name="action" value="take">Take</button>
           </form></div>

         <div class="card"><h2 style="margin-top:0">🎁 Gift a card</h2>
           <form method="post" action="/admin/user/give-card">${csrfField(req)}
             <input type="hidden" name="id" value="${esc(id)}">
             <select name="slug">${options}</select>
             <button class="ok">Mint & give</button>
           </form></div>

         <div class="card"><h2 style="margin-top:0">🎴 Cards (latest ${cards.length})</h2>
           ${cards.length ? `<table><tr><th>Code</th><th>Name</th><th>Rarity</th><th>Ver</th><th>Lv</th><th></th></tr>${cardRows}</table>` : '<p class="muted">No cards.</p>'}</div>`,
      ),
    );
  });

  router.post('/user/currency', async (req: Request, res: Response) => {
    const id = String(req.body.id ?? '').trim();
    const amount = Math.abs(Number.parseInt(String(req.body.amount), 10) || 0);
    const delta = req.body.action === 'take' ? -amount : amount;
    const field = { tickets: 'tickets', dust: 'balance', gems: 'gems' }[String(req.body.currency)] as
      | 'tickets'
      | 'balance'
      | 'gems'
      | undefined;
    if (field && amount > 0 && /^\d{15,21}$/.test(id)) {
      await prisma.$transaction(async (tx) => {
        const user = await tx.user.upsert({ where: { id }, update: {}, create: { id } });
        await tx.user.update({ where: { id }, data: { [field]: Math.max(0, user[field] + delta) } });
      });
      await logAdminAction(
        authedIdentity(req) ?? 'unknown',
        `currency.${req.body.action === 'take' ? 'take' : 'give'}`,
        `${amount.toLocaleString()} ${field}`,
        id,
      );
    }
    res.redirect(`/admin/user?id=${id}`);
  });

  router.post('/user/give-card', async (req: Request, res: Response) => {
    const id = String(req.body.id ?? '').trim();
    const slug = String(req.body.slug ?? '');
    const definition = await prisma.cardDefinition.findUnique({ where: { slug } });
    if (definition && /^\d{15,21}$/.test(id)) {
      await prisma.$transaction(async (tx) => {
        await tx.user.upsert({ where: { id }, update: {}, create: { id } });
        await mintCard(tx, definition.id, id, undefined, false, 'admin_gift');
      });
      await logAdminAction(authedIdentity(req) ?? 'unknown', 'card.gift', definition.name, id);
    }
    res.redirect(`/admin/user?id=${id}`);
  });

  router.post('/card/remove', async (req: Request, res: Response) => {
    const code = String(req.body.code ?? '').trim().toUpperCase();
    const card = await prisma.card.findUnique({ where: { code }, include: { definition: true } });
    if (card) {
      await prisma.$transaction(async (tx) => {
        await tx.userFrame.updateMany({ where: { cardId: card.id }, data: { cardId: null } });
        await tx.card.delete({ where: { id: card.id } });
      });
      await logAdminAction(
        authedIdentity(req) ?? 'unknown',
        'card.remove',
        `${card.definition.name} (${code})`,
        card.ownerId ?? undefined,
      );
    }
    res.redirect(`/admin/user?id=${String(req.body.back ?? '')}`);
  });

  // Character importer — pull a real anime/manga/manhwa/manhua character off
  // AniList (art + details) and register it as a droppable card definition.
  router.get('/import', async (req: Request, res: Response) => {
    const slug = String(req.query.slug ?? '').trim();
    const msg = String(req.query.msg ?? '');
    const err = String(req.query.err ?? '');
    const rarityOptions = Object.values(RARITIES)
      .map((r) => `<option value="${r.key}"${r.key === 'r' ? ' selected' : ''}>${esc(r.label)}</option>`)
      .join('');
    const sourceOptions = IMPORT_SOURCES.map(
      (s) => `<option value="${s.key}"${s.key === 'anime' ? ' selected' : ''} title="${esc(s.description)}">${esc(s.label)}</option>`,
    ).join('');

    let resultCard = '';
    if (slug) {
      const def = await prisma.cardDefinition.findUnique({ where: { slug } });
      if (def) {
        resultCard = `<div class="card"><h2 style="margin-top:0">✓ ${esc(def.name)}</h2>
          <p class="muted">${esc(def.series)} · ${rarityInfo(def.rarity).short} · slug <code>${esc(def.slug)}</code> · live in the pool</p>
          <img src="/img/def/${esc(def.slug)}.png?t=${Date.now()}" alt="${esc(def.name)}" style="width:220px;border-radius:12px"></div>`;
      }
    }

    res.send(
      page(
        'Import character',
        `<p><a href="/admin">← Dashboard</a></p>
         ${msg ? `<div class="card" style="border-color:#3ecf6e"><b style="color:#3ecf6e">${esc(msg)}</b></div>` : ''}
         ${err ? `<div class="card" style="border-color:#e8425a"><b style="color:#e8425a">${esc(err)}</b></div>` : ''}
         <div class="card"><h2 style="margin-top:0">🎴 Import a character</h2>
           <p class="muted">Fuzzy-searches the chosen source — Anime &amp; Manga (AniList + MAL, default), Manhwa/Manhua (MangaDex + MangaUpdates), Games (IGDB), Movies &amp; TV (TMDB), or the series' own Fandom wiki for anything else. You pick the right character from a dropdown, then a portrait — nothing is added until you confirm. Mistyped names still surface close matches. Re-importing the same slug updates the art.</p>
           <form method="post" action="/admin/import/search">${csrfField(req)}
             <input name="character" placeholder="Character, e.g. Levi Ackerman" style="width:260px" required>
             <input name="series" placeholder="Series, e.g. Attack on Titan" style="width:260px" required>
             <select name="source">${sourceOptions}</select>
             <select name="rarity">${rarityOptions}</select>
             <input name="slug" placeholder="Slug (optional)" style="width:160px">
             <button class="ok">Search</button>
           </form></div>
         ${resultCard}`,
      ),
    );
  });

  // Stage 1: fuzzy search → character dropdown. Writes nothing.
  router.post('/import/search', async (req: Request, res: Response) => {
    const character = String(req.body.character ?? '').trim();
    const series = String(req.body.series ?? '').trim();
    const rarity = String(req.body.rarity ?? 'r').trim();
    const slug = String(req.body.slug ?? '').trim();
    const sourceRaw = String(req.body.source ?? 'anime').trim();
    const source = isImportSourceKey(sourceRaw) ? sourceRaw : 'anime';
    if (!character || !series) {
      res.redirect('/admin/import?err=' + encodeURIComponent('Character and series are required.'));
      return;
    }
    try {
      const found = await searchCharacterCandidates({ character, series, rarity, slug: slug || undefined, source });
      // Trim the blob we round-trip through the form (descriptions can be long).
      const slim = found.map((c) => ({ ...c, description: c.description.slice(0, 240) }));
      const options = slim
        .map(
          (c, i) =>
            `<option value="${i}" data-img="${esc(c.image)}">${esc(c.name)} — ${esc(c.series)}${c.seriesMatch ? ' ✓' : ''} [${c.source}]</option>`,
        )
        .join('');

      res.send(
        page(
          'Pick a character',
          `<p><a href="/admin/import">← Back</a></p>
           <div class="card"><h2 style="margin-top:0">🔎 ${slim.length} match(es) for "${esc(character)}"</h2>
             <p class="muted">Pick the right character (✓ = series matched what you typed), then choose a portrait next.</p>
             <form method="post" action="/admin/import/gallery">${csrfField(req)}
               <input type="hidden" name="rarity" value="${esc(rarity)}">
               <input type="hidden" name="slug" value="${esc(slug)}">
               <input type="hidden" name="candidates" value="${esc(JSON.stringify(slim))}">
               <div style="display:flex;gap:16px;align-items:center;flex-wrap:wrap">
                 <img id="cthumb" src="${slim[0] ? esc(slim[0].image) : ''}" style="width:110px;height:150px;object-fit:cover;border-radius:10px;border:2px solid #2c2f3a">
                 <select name="pick" id="pick" size="1" style="min-width:320px">${options}</select>
               </div>
               <button class="ok" style="margin-top:12px">Choose character →</button>
             </form>
           </div>
           <script>
             var sel = document.getElementById('pick');
             sel.addEventListener('change', function () {
               var o = sel.options[sel.selectedIndex];
               if (o && o.dataset.img) document.getElementById('cthumb').src = o.dataset.img;
             });
           </script>`,
        ),
      );
    } catch (e) {
      res.redirect('/admin/import?err=' + encodeURIComponent(e instanceof Error ? e.message : String(e)));
    }
  });

  // Stage 2: portrait gallery for the chosen candidate. Still writes nothing —
  // the Confirm & Add form is what commits. The admin can edit the name/series/
  // slug/source links, pick one or more rarities, and upload their own portrait.
  router.post('/import/gallery', async (req: Request, res: Response) => {
    const rarity = String(req.body.rarity ?? 'r').trim();
    const slugOverride = String(req.body.slug ?? '').trim();
    let list: { name: string; series: string; image: string; nativeName: string | null; description: string; sourceUrl?: string | null; seriesUrl?: string | null; source?: CandidateSource }[] = [];
    try {
      list = JSON.parse(String(req.body.candidates ?? '[]'));
    } catch {
      /* ignore */
    }
    const pick = list[Number.parseInt(String(req.body.pick ?? '0'), 10)];
    if (!pick) {
      res.redirect('/admin/import?err=' + encodeURIComponent('No character selected — try again.'));
      return;
    }
    try {
      const seedName = pick.name;
      const seedSeries = pick.series;
      const seedSlug = slugOverride ? slugify(slugOverride) : slugify(seedName);
      const { images, note } = await buildGallery(pick.image, seedName, seedSeries, pick.source);
      const info = rarityInfo(rarity);
      const renderUrl = (u: string) =>
        `/admin/import/render?u=${encodeURIComponent(u)}&r=${encodeURIComponent(rarity)}&n=${encodeURIComponent(seedName)}&s=${encodeURIComponent(seedSeries)}`;

      const thumbs = images
        .map(
          (u, i) =>
            `<label style="display:inline-block;cursor:pointer;margin:4px;text-align:center">
               <input type="radio" name="url" value="${esc(u)}"${i === 0 ? ' checked' : ''} style="display:block;margin:0 auto 4px">
               <img src="${esc(u)}" style="width:84px;height:118px;object-fit:cover;border-radius:8px;border:2px solid #2c2f3a"></label>`,
        )
        .join('');

      const rarityChecks = Object.values(RARITIES)
        .map(
          (r) =>
            `<label style="display:inline-flex;align-items:center;gap:4px;margin-right:12px">
               <input type="checkbox" name="rarities" value="${r.key}"${r.key === rarity ? ' checked' : ''}> ${esc(r.short)}</label>`,
        )
        .join('');

      const openBatchOptions = (await listBatches({ openOnly: true }))
        .map((b) => `<option value="${esc(b.id)}">${esc(b.name)} — ${b._count.cards} card(s), ${esc(b.status)}</option>`)
        .join('');

      res.send(
        page(
          'Confirm import',
          `<p><a href="/admin/import">← Start over</a></p>
           <div class="card"><h2 style="margin-top:0">${info.emoji} ${esc(seedName)}${pick.nativeName ? ` <span class="muted">${esc(pick.nativeName)}</span>` : ''}</h2>
             <p class="muted">🖼️ ${esc(note)} · <b style="color:#e8b83e">not added yet</b></p>
             ${pick.description ? `<p class="muted">${esc(pick.description.split('\n')[0].slice(0, 300))}</p>` : ''}
             <div style="display:flex;gap:20px;flex-wrap:wrap;align-items:flex-start">
               <div><img id="framed" src="${esc(renderUrl(images[0]))}" alt="preview" style="width:260px;border-radius:12px"></div>
               <div style="flex:1;min-width:280px">
                 <form method="post" action="/admin/import/confirm">${csrfField(req)}
                   <p class="muted" style="margin:4px 0">Details (editable):</p>
                   <div><input name="name" value="${esc(seedName)}" placeholder="Name" style="width:220px" required></div>
                   <div><input name="series" value="${esc(seedSeries)}" placeholder="Series" style="width:220px" required></div>
                   <div><input name="slug" value="${esc(seedSlug)}" placeholder="Slug" style="width:220px"></div>
                   <div><input name="sourceUrl" value="${esc(pick.sourceUrl ?? '')}" placeholder="Character link (MAL/AniList)" style="width:340px"></div>
                   <div><input name="seriesUrl" value="${esc(pick.seriesUrl ?? '')}" placeholder="Series link" style="width:340px"></div>
                   <p class="muted" style="margin:10px 0 4px">Rarities (one or more):</p>
                   <div>${rarityChecks}</div>
                   <p class="muted" style="margin:10px 0 4px">Portrait (${images.length} found), or upload your own:</p>
                   <div id="thumbs">${thumbs}
                     <label style="display:inline-block;cursor:pointer;margin:4px;text-align:center">
                       <input type="radio" name="url" id="uploadRadio" value="" disabled style="display:block;margin:0 auto 4px">
                       <img id="uploadThumb" style="width:84px;height:118px;object-fit:cover;border-radius:8px;border:2px dashed #5865f2;display:none"></label>
                   </div>
                   <div style="margin-top:8px"><input type="file" id="uploadFile" accept="image/*"></div>
                   <button class="ok" style="margin-top:10px" name="mode" value="live">✅ Confirm &amp; Add (live now)</button>
                   <a href="/admin/import"><button type="button" class="danger">❌ Cancel</button></a>
                   <p class="muted" style="margin:14px 0 4px">…or stage it to a <a href="/admin/queue">release batch</a> — hidden from drops/pulls until the batch is released:</p>
                   <select name="batch"><option value="new">＋ New batch…</option>${openBatchOptions}</select>
                   <input name="batchName" placeholder="New batch name" style="width:180px">
                   <button name="mode" value="queue" style="background:#e8b83e;color:#14151a">📦 Queue to batch</button>
                 </form>
               </div>
             </div>
           </div>
           <script>
             var framed = document.getElementById('framed');
             var ladder = ['c','r','sr','ssr','ur'];
             function checkedRarities() {
               var out = [];
               ladder.forEach(function (k) { var el = document.querySelector('input[name=rarities][value=' + k + ']'); if (el && el.checked) out.push(k); });
               return out.length ? out : ['r'];
             }
             function val(name) { var el = document.querySelector('input[name=' + name + ']'); return el ? el.value : ''; }
             function updatePreview() {
               var p = document.querySelector('input[name=url]:checked');
               if (!p || !p.value) return;
               if (p.value.slice(0, 5) === 'data:') { framed.src = p.value; return; } // uploaded portrait — show raw
               framed.src = '/admin/import/render?u=' + encodeURIComponent(p.value) +
                 '&r=' + encodeURIComponent(checkedRarities().join(',')) +
                 '&n=' + encodeURIComponent(val('name')) + '&s=' + encodeURIComponent(val('series'));
             }
             document.querySelectorAll('input[name=url]').forEach(function (r) { r.addEventListener('change', updatePreview); });
             document.querySelectorAll('input[name=rarities]').forEach(function (r) { r.addEventListener('change', updatePreview); });
             ['name','series'].forEach(function (n) { var el = document.querySelector('input[name=' + n + ']'); if (el) el.addEventListener('change', updatePreview); });
             document.getElementById('uploadFile').addEventListener('change', function () {
               var f = this.files && this.files[0];
               if (!f) return;
               var reader = new FileReader();
               reader.onload = function () {
                 var radio = document.getElementById('uploadRadio');
                 radio.value = reader.result; radio.disabled = false; radio.checked = true;
                 var thumb = document.getElementById('uploadThumb');
                 thumb.src = reader.result; thumb.style.display = 'block';
                 updatePreview();
               };
               reader.readAsDataURL(f);
             });
           </script>`,
        ),
      );
    } catch (e) {
      res.redirect('/admin/import?err=' + encodeURIComponent(e instanceof Error ? e.message : String(e)));
    }
  });

  // Renders a framed card preview from a remote portrait URL (admin-gated by the
  // router). `r` may be a comma-separated rarity list — when more than one, the
  // preview is a strip showing the SAME portrait in each selected rarity, so
  // the admin sees every variant that will be created. Response is cacheable by
  // (u, r, n, s) — toggling back to a previously-seen combo is then instant, so
  // the picker never feels laggy on repeat selections.
  router.get('/import/render', async (req: Request, res: Response) => {
    try {
      const { buffer } = await downloadImage(String(req.query.u ?? ''));
      const name = String(req.query.n ?? 'Preview');
      const series = String(req.query.s ?? '');
      const rarities = String(req.query.r ?? 'r').split(',').map((s) => s.trim()).filter(Boolean);
      const specs = (rarities.length ? rarities : ['r']).map((rar) => ({
        slug: 'import-preview',
        name,
        series,
        rarity: rar,
        printNumber: 1,
        condition: 'mint',
        art: buffer,
      }));
      const png = specs.length > 1 ? await renderDropRow(specs) : await renderCard(specs[0]);
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.end(png);
    } catch {
      res.status(502).end();
    }
  });

  // Stage 2: commit — save the portrait per rarity variant + register the rows.
  router.post('/import/confirm', async (req: Request, res: Response) => {
    const rawSlug = String(req.body.slug ?? '').trim();
    const name = String(req.body.name ?? '').trim();
    const series = String(req.body.series ?? '').trim();
    const sourceUrl = String(req.body.sourceUrl ?? '').trim() || null;
    const seriesUrl = String(req.body.seriesUrl ?? '').trim() || null;
    const url = String(req.body.url ?? '').trim();
    // Checkboxes: undefined (none) | string (one) | string[] (many).
    const raw = req.body.rarities;
    const rarities = (Array.isArray(raw) ? raw : raw != null ? [raw] : []).map((r) => String(r).trim()).filter(Boolean);
    const slug = rawSlug ? slugify(rawSlug) : slugify(name);
    if (!slug || !name || !url) {
      res.redirect('/admin/import?err=' + encodeURIComponent('Name and a portrait are required — try again.'));
      return;
    }
    if (rarities.length === 0) {
      res.redirect('/admin/import?err=' + encodeURIComponent('Pick at least one rarity.'));
      return;
    }
    try {
      const input: CommitCharacterInput = { slug, name, series, sourceUrl, seriesUrl, rarities, imageUrl: url };

      // Queue fork: stage into a release batch instead of going live now.
      if (String(req.body.mode ?? 'live') === 'queue') {
        const actor = authedIdentity(req) ?? 'unknown';
        let batchId = String(req.body.batch ?? '');
        if (!batchId || batchId === 'new') {
          const created = await createBatch(actor, String(req.body.batchName ?? ''));
          if (!created.ok || !created.batchId) {
            res.redirect('/admin/import?err=' + encodeURIComponent(created.message));
            return;
          }
          batchId = created.batchId;
        }
        const reply = await queueCardToBatch(actor, batchId, input);
        if (!reply.ok) {
          res.redirect('/admin/import?err=' + encodeURIComponent(reply.message));
          return;
        }
        const flash = reply.message.replace(/\*\*/g, '') + (reply.warning ? ` ⚠️ ${reply.warning}` : '');
        res.redirect(`/admin/queue/${encodeURIComponent(batchId)}?msg=${encodeURIComponent(flash)}`);
        return;
      }

      await commitCharacter(input);
      const { variants } = await registerCharacterInDb(input);
      const newCount = variants.filter((v) => v.isNew).length;
      const rarityList = variants.map((v) => v.rarity.toUpperCase()).join(', ');
      await logAdminAction(authedIdentity(req) ?? 'unknown', newCount > 0 ? 'character.import' : 'character.update', `${name} (${series}) [${rarityList}]`);
      res.redirect(`/admin/import?slug=${encodeURIComponent(slug)}&msg=${encodeURIComponent(`Added ${name} — ${variants.length} variant(s): ${rarityList}.`)}`);
    } catch (e) {
      res.redirect('/admin/import?err=' + encodeURIComponent(e instanceof Error ? e.message : String(e)));
    }
  });

  // Release queue — staged event-card batches (lib/releaseQueue.ts). Cards
  // queued here are invisible to players until the batch is released.
  const RELEASE_PILL: Record<string, string> = {
    pending: '<span class="pill off">PENDING</span>',
    scheduled: '<span class="pill" style="background:#e8b83e;color:#14151a">SCHEDULED</span>',
    releasing: '<span class="pill" style="background:#5865f2">RELEASING</span>',
    released: '<span class="pill on">RELEASED</span>',
    cancelled: '<span class="pill" style="background:#e8425a">CANCELLED</span>',
  };
  const flashCards = (req: Request) => {
    const msg = String(req.query.msg ?? '');
    const err = String(req.query.err ?? '');
    return (
      (msg ? `<div class="card" style="border-color:#3ecf6e"><b style="color:#3ecf6e">${esc(msg)}</b></div>` : '') +
      (err ? `<div class="card" style="border-color:#e8425a"><b style="color:#e8425a">${esc(err)}</b></div>` : '')
    );
  };

  router.get('/queue', async (req: Request, res: Response) => {
    const batches = await listBatches({ limit: 50 });
    const rows = batches
      .map(
        (b) =>
          `<tr><td><a href="/admin/queue/${esc(b.id)}"><b>${esc(b.name)}</b></a></td>
           <td>${RELEASE_PILL[b.status] ?? esc(b.status)}</td><td>${b._count.cards}</td>
           <td class="muted">${b.status === 'scheduled' && b.scheduledAt ? esc(formatInstant(b.scheduledAt)) : b.releasedAt ? esc(formatInstant(b.releasedAt)) : '—'}</td>
           <td class="muted"><code>${esc(b.createdBy)}</code></td></tr>`,
      )
      .join('');
    res.send(
      page(
        'Release queue',
        `<p><a href="/admin">← Dashboard</a></p>
         ${flashCards(req)}
         <div class="card"><h2 style="margin-top:0">📦 Release queue</h2>
           <p class="muted">Stage event cards ahead of time and release them all at once — immediately or on a schedule.
             Queued cards are completely hidden (no drops, pulls, or lookup) until their batch is released.
             Queue cards from the <a href="/admin/import">importer</a> (📦 Queue to batch) or Discord's <code>/import</code>.</p>
           <form method="post" action="/admin/queue/create">${csrfField(req)}
             <input name="name" placeholder="Batch name, e.g. Summer Event 2026" style="width:280px" maxlength="60" required>
             <button class="ok">Create batch</button></form></div>
         <div class="card">${
           batches.length
             ? `<table><tr><th>Batch</th><th>Status</th><th>Cards</th><th>Releases / released</th><th>Created by</th></tr>${rows}</table>`
             : '<p class="muted">No batches yet.</p>'
         }</div>`,
      ),
    );
  });

  router.get('/queue/card/:id.png', async (req: Request, res: Response) => {
    const id = Number.parseInt(String(req.params.id), 10);
    const card = Number.isNaN(id) ? null : await prisma.releaseBatchCard.findUnique({ where: { id } });
    if (!card) {
      res.status(404).end();
      return;
    }
    try {
      const png = await renderStagedCard(card);
      res.setHeader('Content-Type', 'image/png');
      // Admin router only — never expose staged art on a public route.
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.end(png);
    } catch {
      res.status(502).end();
    }
  });

  router.get('/queue/:id', async (req: Request, res: Response) => {
    const batch = await getBatch(String(req.params.id));
    if (!batch) {
      res.redirect('/admin/queue?err=' + encodeURIComponent('No such batch.'));
      return;
    }
    const open = batch.status === 'pending' || batch.status === 'scheduled';
    const back = `/admin/queue/${esc(batch.id)}`;
    const hidden = `${csrfField(req)}<input type="hidden" name="batch" value="${esc(batch.id)}">`;

    const cardTiles = batch.cards
      .map((c) => {
        const rarities = (JSON.parse(c.rarities) as string[]).map((r) => rarityInfo(r).short).join(', ');
        const state = c.releasedAt ? '<span class="pill on">LIVE</span>' : c.error ? `<span class="pill" style="background:#e8425a" title="${esc(c.error)}">FAILED</span>` : '<span class="pill off">STAGED</span>';
        return `<div style="width:180px;text-align:center" class="card">
          <img src="/admin/queue/card/${c.id}.png" alt="${esc(c.name)}" style="width:150px;border-radius:10px">
          <div><b>${esc(c.name)}</b></div>
          <div class="muted">${esc(c.series)}</div>
          <div class="muted">${esc(rarities)} · <code>${esc(c.slug)}</code>${c.imageBytes ? ` · ${(c.imageBytes / 1024).toFixed(0)} KB` : ''}</div>
          <div style="margin-top:6px">${state}
            ${open ? `<form class="inline" method="post" action="/admin/queue/card/remove">${hidden}<input type="hidden" name="cardId" value="${c.id}"><button class="danger">Remove</button></form>` : ''}</div>
          ${c.error && !c.releasedAt ? `<div class="muted" style="color:#e8425a">${esc(c.error.slice(0, 120))}</div>` : ''}
        </div>`;
      })
      .join('');

    const failedCount = batch.cards.filter((c) => !c.releasedAt && c.error).length;
    const controls = open
      ? `<div class="card"><h2 style="margin-top:0">⚙️ Batch settings</h2>
           <form method="post" action="/admin/queue/rename">${hidden}
             <input name="name" value="${esc(batch.name)}" maxlength="60" style="width:240px" required>
             <input name="note" value="${esc(batch.note)}" placeholder="Announcement blurb (optional)" style="width:320px" maxlength="500">
             <button>Save</button></form>
           <form method="post" action="/admin/queue/announce">${hidden}
             <input name="channelId" value="${esc(batch.announceChannelId ?? '')}" placeholder="Announce channel ID (empty = silent)" style="width:280px">
             <button>Set announcement</button></form>
           <hr style="border-color:#2c2f3a">
           <form class="inline" method="post" action="/admin/queue/schedule">${hidden}
             <input type="datetime-local" name="when" required>
             <select name="tz"><option value="pt">PT (PST/PDT)</option><option value="utc">UTC</option></select>
             <button style="background:#e8b83e;color:#14151a">⏰ Schedule release</button></form>
           ${batch.status === 'scheduled' ? `<form class="inline" method="post" action="/admin/queue/unschedule">${hidden}<button>Unschedule</button></form>` : ''}
           <hr style="border-color:#2c2f3a">
           <form class="inline" method="post" action="/admin/queue/release" onsubmit="return confirm('Release ${esc(batch.name)} NOW? Its ${batch.cards.length} card(s) go live in the pool — this cannot be undone.')">${hidden}
             <input type="hidden" name="confirm" value="yes"><button class="ok">🚀 Release now</button></form>
           <form class="inline" method="post" action="/admin/queue/cancel" onsubmit="return confirm('Cancel this batch? Its queued cards will never go live.')">${hidden}
             <button class="danger">🗑️ Cancel batch</button></form></div>`
      : failedCount > 0
        ? `<div class="card"><b style="color:#e8425a">${failedCount} card(s) failed to release.</b>
             <form class="inline" method="post" action="/admin/queue/release">${hidden}
               <input type="hidden" name="confirm" value="yes"><button class="ok">🔁 Retry failed</button></form></div>`
        : '';

    res.send(
      page(
        `Batch: ${batch.name}`,
        `<p><a href="/admin/queue">← Release queue</a></p>
         ${flashCards(req)}
         <div class="card"><h2 style="margin-top:0">📦 ${esc(batch.name)} ${RELEASE_PILL[batch.status] ?? ''}</h2>
           <p class="muted">${batch.cards.length} card(s)
             ${batch.status === 'scheduled' && batch.scheduledAt ? ` · releases <b>${esc(formatInstant(batch.scheduledAt))}</b>` : ''}
             ${batch.releasedAt ? ` · released ${esc(formatInstant(batch.releasedAt))} by <code>${esc(batch.releasedBy ?? '?')}</code>` : ''}
             · announce: ${batch.announceChannelId ? `<code>${esc(batch.announceChannelId)}</code>` : 'silent'}
             ${batch.note ? `<br>📝 ${esc(batch.note)}` : ''}</p></div>
         ${controls}
         <div style="display:flex;flex-wrap:wrap;gap:4px">${cardTiles || '<p class="muted">No cards queued yet — use the importer\'s 📦 Queue to batch.</p>'}</div>`,
      ),
    );
  });

  const releaseActor = (req: Request) => authedIdentity(req) ?? 'unknown';
  const backToBatch = (req: Request, res: Response, reply: { ok: boolean; message: string; warning?: string }) => {
    const id = String(req.body.batch ?? '');
    const text = reply.message.replace(/\*\*/g, '') + (reply.warning ? ` ⚠️ ${reply.warning}` : '');
    res.redirect(`/admin/queue/${encodeURIComponent(id)}?${reply.ok ? 'msg' : 'err'}=${encodeURIComponent(text)}`);
  };

  router.post('/queue/create', async (req: Request, res: Response) => {
    const reply = await createBatch(releaseActor(req), String(req.body.name ?? ''));
    if (reply.ok && reply.batchId) res.redirect(`/admin/queue/${encodeURIComponent(reply.batchId)}`);
    else res.redirect('/admin/queue?err=' + encodeURIComponent(reply.message));
  });

  router.post('/queue/rename', async (req: Request, res: Response) => {
    const reply = await renameBatch(releaseActor(req), String(req.body.batch ?? ''), {
      name: String(req.body.name ?? ''),
      note: String(req.body.note ?? ''),
    });
    backToBatch(req, res, reply);
  });

  router.post('/queue/schedule', async (req: Request, res: Response) => {
    const parsed = parseScheduleInput(String(req.body.when ?? ''), (String(req.body.tz ?? 'pt') === 'utc' ? 'utc' : 'pt') as ScheduleTz);
    if (!parsed.ok) {
      backToBatch(req, res, { ok: false, message: parsed.message });
      return;
    }
    const reply = await scheduleBatch(releaseActor(req), String(req.body.batch ?? ''), parsed.date);
    backToBatch(req, res, reply);
  });

  router.post('/queue/unschedule', async (req: Request, res: Response) => {
    const reply = await scheduleBatch(releaseActor(req), String(req.body.batch ?? ''), null);
    backToBatch(req, res, reply);
  });

  router.post('/queue/announce', async (req: Request, res: Response) => {
    const raw = String(req.body.channelId ?? '').trim();
    if (raw && !/^\d{15,21}$/.test(raw)) {
      backToBatch(req, res, { ok: false, message: 'Channel ID must be a Discord snowflake (or empty to clear).' });
      return;
    }
    const reply = await setAnnounceChannel(releaseActor(req), String(req.body.batch ?? ''), raw || null);
    backToBatch(req, res, reply);
  });

  router.post('/queue/release', async (req: Request, res: Response) => {
    if (String(req.body.confirm ?? '') !== 'yes') {
      backToBatch(req, res, { ok: false, message: 'Release not confirmed.' });
      return;
    }
    const reply = await releaseBatchNow(releaseActor(req), String(req.body.batch ?? ''));
    backToBatch(req, res, reply);
  });

  router.post('/queue/cancel', async (req: Request, res: Response) => {
    const reply = await cancelBatch(releaseActor(req), String(req.body.batch ?? ''));
    if (reply.ok) res.redirect('/admin/queue?msg=' + encodeURIComponent(reply.message));
    else backToBatch(req, res, reply);
  });

  router.post('/queue/card/remove', async (req: Request, res: Response) => {
    const cardId = Number.parseInt(String(req.body.cardId ?? ''), 10);
    const reply = Number.isNaN(cardId)
      ? { ok: false, message: 'Bad card id.' }
      : await removeCardFromBatch(releaseActor(req), cardId);
    backToBatch(req, res, reply);
  });

  // Backups — tiered DB snapshots (see src/lib/backup.ts). List what's on the
  // volume, trigger an immediate backup, and download a snapshot. Restore is
  // CLI-only (npm run restore:backup) — too destructive for a web button.
  router.get('/backups', async (req: Request, res: Response) => {
    const msg = String(req.query.msg ?? '');
    const err = String(req.query.err ?? '');
    const entries = listBackups();
    const fmtSize = (b: number) => (b < 1024 * 1024 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`);
    const byTier = TIERS.map((t) => {
      const rows = entries
        .filter((e) => e.tier === t.name)
        .map(
          (e) =>
            `<tr><td>${esc(e.filename)}</td><td>${fmtSize(e.bytes)}</td><td class="muted">${e.mtime.toISOString().replace('T', ' ').slice(0, 19)}</td>
             <td><a href="/admin/backups/download?tier=${esc(e.tier)}&file=${encodeURIComponent(e.filename)}">⬇️ Download</a></td></tr>`,
        )
        .join('');
      return `<h2>${esc(t.name)} <span class="muted">(keep ${t.keep})</span></h2>${
        rows ? `<table><tr><th>File</th><th>Size</th><th>Taken (UTC)</th><th></th></tr>${rows}</table>` : '<p class="muted">No backups yet.</p>'
      }`;
    }).join('');

    res.send(
      page(
        'Backups',
        `<p><a href="/admin">← Dashboard</a></p>
         ${msg ? `<div class="card" style="border-color:#3ecf6e"><b style="color:#3ecf6e">${esc(msg)}</b></div>` : ''}
         ${err ? `<div class="card" style="border-color:#e8425a"><b style="color:#e8425a">${esc(err)}</b></div>` : ''}
         <div class="card"><h2 style="margin-top:0">💾 Database backups</h2>
           <p class="muted">Full JSON snapshots of every table, taken automatically on a tiered schedule
             (${TIERS.map((t) => t.name).join(' · ')}). Stored on the volume <code>${esc(backupConfig.dir)}</code>${
               backupS3Enabled ? ' and mirrored off-site to S3/R2' : ' <b style="color:#e8b83e">(no off-site S3 configured — set BACKUP_S3_* to survive volume loss)</b>'
             }.</p>
           <form method="post" action="/admin/backups/run">${csrfField(req)}<button class="ok">▶️ Run backup now</button></form>
           <p class="muted" style="margin-top:8px">Restore is CLI-only: <code>npm run restore:backup -- &lt;file&gt; --yes</code> (destructive — wipes &amp; replaces every table).</p>
         </div>
         ${byTier}`,
      ),
    );
  });

  router.post('/backups/run', async (req: Request, res: Response) => {
    try {
      const r = await backupNow();
      await logAdminAction(authedIdentity(req) ?? 'unknown', 'backup.run', `${r.filename} (${(r.bytes / 1024).toFixed(0)}KB)`);
      res.redirect('/admin/backups?msg=' + encodeURIComponent(`Backup written: ${r.filename}${r.s3 ? ' + S3' : ''}.`));
    } catch (e) {
      res.redirect('/admin/backups?err=' + encodeURIComponent(e instanceof Error ? e.message : String(e)));
    }
  });

  router.get('/backups/download', (req: Request, res: Response) => {
    const p = backupFilePath(String(req.query.tier ?? ''), String(req.query.file ?? ''));
    if (!p) {
      res.status(404).send('Not found');
      return;
    }
    res.download(p);
  });

  // Market oversight — all active listings, sale history via CardEvents.
  router.get('/market', async (_req: Request, res: Response) => {
    const [listings, recentSales, totalListed] = await Promise.all([
      prisma.marketListing.findMany({
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: { card: { include: { definition: true } } },
      }),
      prisma.cardEvent.findMany({
        where: { reason: 'market' },
        orderBy: { createdAt: 'desc' },
        take: 40,
        include: { card: { include: { definition: true } } },
      }),
      prisma.marketListing.count(),
    ]);

    const listRows = listings
      .map(
        (l) =>
          `<tr><td class="muted small">${l.createdAt.toLocaleString()}</td>
           <td><a href="/admin/user?id=${esc(l.sellerId)}"><code>${esc(l.sellerId)}</code></a></td>
           <td>${esc(l.card.definition.name)} <code>${esc(l.card.code)}</code> (${rarityInfo(l.card.definition.rarity).short})</td>
           <td>${l.price.toLocaleString()} ${esc(marketCurrencyLabel(l.currency))}</td>
           <td><code>${esc(l.id)}</code></td></tr>`,
      )
      .join('');

    const saleRows = recentSales
      .map(
        (e) =>
          `<tr><td class="muted small">${e.createdAt.toLocaleString()}</td>
           <td>${esc(e.card.definition.name)} <code>${esc(e.card.code)}</code></td>
           <td><a href="/admin/user?id=${esc(e.fromUserId ?? '')}"><code>${esc(e.fromUserId ?? '—')}</code></a></td>
           <td><a href="/admin/user?id=${esc(e.toUserId)}"><code>${esc(e.toUserId)}</code></a></td></tr>`,
      )
      .join('');

    res.send(
      page(
        'Market',
        `<p><a href="/admin">← Dashboard</a></p>
         <h1>🏪 Marketplace</h1>
         <p class="muted">${totalListed} active listing(s). A ${Math.round(GAME.marketFeePct * 100)}% fee is burned on every sale (economy sink). Sale history comes from card provenance events.</p>
         <div class="card"><h2 style="margin-top:0">Active listings (latest ${listings.length})</h2>
           ${listings.length ? `<table><tr><th>Listed</th><th>Seller</th><th>Card</th><th>Price</th><th>ID</th></tr>${listRows}</table>` : '<p class="muted">No active listings.</p>'}</div>
         <div class="card"><h2 style="margin-top:0">Recent sales (last ${recentSales.length})</h2>
           ${recentSales.length ? `<table><tr><th>When</th><th>Card</th><th>Seller</th><th>Buyer</th></tr>${saleRows}</table>` : '<p class="muted">No sales yet.</p>'}</div>`,
      ),
    );
  });

  // Audit log itself — gated to SUPER_ADMINS, not just BOT_ADMINS (see
  // config.ts). Ordinary admins can perform actions but not read the log of
  // who performed them; only the tighter allowlist can.
  router.get('/audit-log', async (req: Request, res: Response) => {
    const identity = authedIdentity(req);
    if (!identity || (identity !== LEGACY_IDENTITY && !isSuperAdmin(identity))) {
      res.status(403).send(page('Forbidden', '<p><a href="/admin">← Dashboard</a></p><h1>🔒 Restricted</h1><p class="muted">This log is only visible to super admins.</p>'));
      return;
    }

    const AUDIT_PER_PAGE = 50;
    const pageNum = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1);
    const [total, entries] = await Promise.all([
      prisma.adminAuditLog.count(),
      prisma.adminAuditLog.findMany({
        orderBy: { createdAt: 'desc' },
        skip: (pageNum - 1) * AUDIT_PER_PAGE,
        take: AUDIT_PER_PAGE,
      }),
    ]);
    const totalPages = Math.max(1, Math.ceil(total / AUDIT_PER_PAGE));

    const rows = entries
      .map(
        (e) =>
          `<tr><td class="muted small">${e.createdAt.toLocaleString()}</td>
           <td><a href="/admin/user?id=${esc(e.actorId)}"><code>${esc(e.actorId)}</code></a></td>
           <td><code>${esc(e.action)}</code></td>
           <td>${e.targetId ? `<a href="/admin/user?id=${esc(e.targetId)}"><code>${esc(e.targetId)}</code></a>` : '<span class="muted">—</span>'}</td>
           <td>${esc(e.detail) || '<span class="muted">—</span>'}</td></tr>`,
      )
      .join('');

    const pager = `<p class="small muted">
      ${pageNum > 1 ? `<a href="/admin/audit-log?page=${pageNum - 1}">← Newer</a>` : ''}
      Page ${pageNum} / ${totalPages} (${total} logged action${total === 1 ? '' : 's'})
      ${pageNum < totalPages ? `<a href="/admin/audit-log?page=${pageNum + 1}">Older →</a>` : ''}
    </p>`;

    res.send(
      page(
        'Audit Log',
        `<p><a href="/admin">← Dashboard</a></p>
         <h1>🔒 Admin Audit Log</h1>
         <p class="muted">Every mutating action taken from this panel — bans, sandbox grants, currency edits, card gifts/removals. Visible only to super admins.</p>
         ${pager}
         ${total > 0 ? `<table><tr><th>When</th><th>Admin</th><th>Action</th><th>Target</th><th>Detail</th></tr>${rows}</table>` : '<p class="muted">No admin actions logged yet.</p>'}
         ${pager}`,
      ),
    );
  });

  return router;
}
