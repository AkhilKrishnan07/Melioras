// Admin panel — mounted at /admin by src/web/server.ts. Access requires a
// Discord session whose account is on BOT_ADMINS (re-checked every request),
// or the optional break-glass secret login.
//
// Features: per-user sandbox eligibility, give/take currencies, gift/remove
// cards, and the ban list.
import express, { Request, Response, Router } from 'express';
import { isBotAdmin, panelConfig } from '../config';
import { GAME } from '../lib/constants';
import { prisma } from '../lib/db';
import { mintCard } from '../lib/mint';
import { rarityInfo } from '../lib/rarity';
import { setSandboxEligibility } from '../lib/sandbox';
import { banUser, unbanUser } from '../lib/settings';
import { authedIdentity, LEGACY_IDENTITY, oauthConfigured } from '../web/auth';

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function page(title: string, body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>
  :root { color-scheme: dark; }
  body { font-family: system-ui, sans-serif; background: #14151a; color: #e8e9ed; max-width: 900px; margin: 0 auto; padding: 24px; }
  h1, h2 { color: #fff; } h1 { font-size: 1.5rem; } h2 { font-size: 1.1rem; margin-top: 2rem; }
  .card { background: #1e2027; border: 1px solid #2c2f3a; border-radius: 12px; padding: 16px 20px; margin: 12px 0; }
  input, select { background: #14151a; color: #e8e9ed; border: 1px solid #3a3e4d; border-radius: 8px; padding: 8px 10px; margin: 2px 4px 2px 0; }
  button { background: #5865f2; color: #fff; border: 0; border-radius: 8px; padding: 8px 14px; cursor: pointer; margin: 2px; }
  button.danger { background: #e8425a; } button.ok { background: #3ecf6e; color: #14151a; }
  table { width: 100%; border-collapse: collapse; } td, th { padding: 6px 8px; border-bottom: 1px solid #2c2f3a; text-align: left; font-size: 0.92rem; }
  .pill { display: inline-block; padding: 2px 10px; border-radius: 999px; font-size: 0.8rem; font-weight: 700; }
  .on { background: #3ecf6e; color: #14151a; } .off { background: #3a3e4d; }
  a { color: #8fb4ff; } form.inline { display: inline; }
  .muted { color: #9aa0b0; font-size: 0.88rem; }
</style></head><body><h1>🎴 TCG Admin Panel</h1>${body}</body></html>`;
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

  router.get('/', async (req: Request, res: Response) => {
    const identity = authedIdentity(req);
    const whoami =
      identity === LEGACY_IDENTITY
        ? 'Signed in with the fallback secret'
        : `Signed in via Discord as <code>${esc(identity ?? '')}</code>`;
    const [users, cards, clans, bans, testers] = await Promise.all([
      prisma.user.count(),
      prisma.card.count(),
      prisma.clan.count(),
      prisma.bannedUser.findMany({ orderBy: { createdAt: 'desc' } }),
      prisma.user.findMany({ where: { sandbox: true }, select: { id: true, sandboxActive: true } }),
    ]);

    const banRows = bans
      .map(
        (b) =>
          `<tr><td><code>${esc(b.userId)}</code></td><td>${esc(b.reason ?? '—')}</td>
           <td><form class="inline" method="post" action="/admin/unban"><input type="hidden" name="id" value="${esc(b.userId)}"><button class="ok">Unban</button></form></td></tr>`,
      )
      .join('');

    const testerRows = testers
      .map(
        (t) =>
          `<tr><td><a href="/admin/user?id=${esc(t.id)}"><code>${esc(t.id)}</code></a></td>
           <td><span class="pill ${t.sandboxActive ? 'on' : 'off'}">${t.sandboxActive ? 'IN SANDBOX' : 'idle'}</span></td>
           <td><form class="inline" method="post" action="/admin/user/sandbox"><input type="hidden" name="id" value="${esc(t.id)}"><input type="hidden" name="state" value="off"><input type="hidden" name="back" value="/"><button class="danger">Revoke</button></form></td></tr>`,
      )
      .join('');

    res.send(
      page(
        'Dashboard',
        `<p class="muted">${whoami} · <a href="/logout">Log out</a> · <a href="/">Player site</a></p>
         <div class="card"><b>${users}</b> users · <b>${cards}</b> cards minted · <b>${clans}</b> clans</div>

         <div class="card"><h2 style="margin-top:0">🧪 Sandbox testers (${testers.length})</h2>
           <p class="muted">Eligible testers toggle the sandbox themselves with /sandbox on|off. Inside it: no cooldowns, isolated progress (wiped on exit), real cards read-only, no trades or clan changes. Revoking eligibility force-exits their session.</p>
           <form method="post" action="/admin/user/sandbox">
             <input name="id" placeholder="Discord user ID" style="width:230px">
             <input type="hidden" name="state" value="on"><input type="hidden" name="back" value="/">
             <button class="ok">Grant eligibility</button></form>
           ${testers.length ? `<table><tr><th>User ID</th><th>Status</th><th></th></tr>${testerRows}</table>` : ''}</div>

         <div class="card"><h2 style="margin-top:0">👤 Manage a user</h2>
           <form method="get" action="/admin/user"><input name="id" placeholder="Discord user ID" style="width:280px"><button>Open</button></form></div>

         <div class="card"><h2 style="margin-top:0">🚫 Ban list (${bans.length})</h2>
           <form method="post" action="/admin/ban">
             <input name="id" placeholder="Discord user ID" style="width:230px">
             <input name="reason" placeholder="Reason (optional)" style="width:260px">
             <button class="danger">Ban</button></form>
           ${bans.length ? `<table><tr><th>User ID</th><th>Reason</th><th></th></tr>${banRows}</table>` : '<p class="muted">No banned users.</p>'}</div>`,
      ),
    );
  });

  router.post('/user/sandbox', async (req: Request, res: Response) => {
    const id = String(req.body.id ?? '').trim();
    if (/^\d{15,21}$/.test(id)) await setSandboxEligibility(id, req.body.state === 'on');
    res.redirect(String(req.body.back ?? '') === '/' ? '/admin' : `/admin/user?id=${id}`);
  });

  router.post('/ban', async (req: Request, res: Response) => {
    const id = String(req.body.id ?? '').trim();
    if (/^\d{15,21}$/.test(id)) await banUser(id, String(req.body.reason ?? '').trim() || undefined);
    res.redirect('/admin');
  });

  router.post('/unban', async (req: Request, res: Response) => {
    await unbanUser(String(req.body.id ?? '').trim());
    res.redirect('/admin');
  });

  router.get('/user', async (req: Request, res: Response) => {
    const id = String(req.query.id ?? '').trim();
    if (!/^\d{15,21}$/.test(id)) {
      res.redirect('/admin');
      return;
    }
    const user = await prisma.user.upsert({ where: { id }, update: {}, create: { id } });
    const [cards, definitions, banned] = await Promise.all([
      prisma.card.findMany({
        where: { ownerId: id },
        include: { definition: true },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
      prisma.cardDefinition.findMany({ orderBy: { name: 'asc' } }),
      prisma.bannedUser.findUnique({ where: { userId: id } }),
    ]);

    const cardRows = cards
      .map(
        (c) =>
          `<tr><td><code>${esc(c.code)}</code></td><td>${esc(c.definition.name)}${c.sandboxed ? ' 🧪' : ''}${c.morph ? ' 🌈' : ''}</td>
           <td>${rarityInfo(c.definition.rarity).short}</td><td>v${c.printNumber}</td><td>Lv${c.level}</td>
           <td><form class="inline" method="post" action="/admin/card/remove"><input type="hidden" name="code" value="${esc(c.code)}"><input type="hidden" name="back" value="${esc(id)}"><button class="danger">Remove</button></form></td></tr>`,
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
           <form class="inline" method="post" action="/admin/user/sandbox" style="margin-left:12px">
             <input type="hidden" name="id" value="${esc(id)}"><input type="hidden" name="state" value="${user.sandbox ? 'off' : 'on'}">
             <button class="${user.sandbox ? 'danger' : 'ok'}">${user.sandbox ? 'Revoke sandbox eligibility' : 'Grant sandbox eligibility'}</button></form></div>

         <div class="card"><h2 style="margin-top:0">💰 Give / take currency</h2>
           <form method="post" action="/admin/user/currency">
             <input type="hidden" name="id" value="${esc(id)}">
             <select name="currency"><option value="tickets">${GAME.ticketName}</option><option value="dust">${GAME.dustName}</option><option value="gems">${GAME.gemName}</option></select>
             <input type="number" name="amount" min="1" value="100" style="width:120px">
             <button class="ok" name="action" value="give">Give</button>
             <button class="danger" name="action" value="take">Take</button>
           </form></div>

         <div class="card"><h2 style="margin-top:0">🎁 Gift a card</h2>
           <form method="post" action="/admin/user/give-card">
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
        await mintCard(tx, definition.id, id);
      });
    }
    res.redirect(`/admin/user?id=${id}`);
  });

  router.post('/card/remove', async (req: Request, res: Response) => {
    const code = String(req.body.code ?? '').trim().toUpperCase();
    const card = await prisma.card.findUnique({ where: { code } });
    if (card) {
      await prisma.$transaction(async (tx) => {
        await tx.userFrame.updateMany({ where: { cardId: card.id }, data: { cardId: null } });
        await tx.card.delete({ where: { id: card.id } });
      });
    }
    res.redirect(`/admin/user?id=${String(req.body.back ?? '')}`);
  });

  return router;
}
