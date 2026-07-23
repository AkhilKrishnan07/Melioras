// Shared Discord OAuth + session auth for the whole website (player pages
// and the /admin panel). Any Discord account may sign in; role checks happen
// per-route (admin routes require BOT_ADMINS membership).
//
// Session cookie: "<identity>.<hmac(identity)>" where identity is a Discord
// user id, or the legacy break-glass marker for secret-based admin login.
import * as crypto from 'crypto';
import express, { Request, Response, Router } from 'express';
import { config, panelConfig } from '../config';

export const COOKIE_NAME = 'tcg_session';
export const LEGACY_IDENTITY = 'legacy-secret';

function sign(identity: string): string {
  return crypto.createHmac('sha256', panelConfig.signingKey).update(identity).digest('hex');
}

export function sessionCookie(identity: string): string {
  return `${COOKIE_NAME}=${identity}.${sign(identity)}; HttpOnly; Path=/; Max-Age=604800; SameSite=Lax`;
}

/** Verified identity from the session cookie (Discord id or legacy marker). */
export function authedIdentity(req: Request): string | null {
  const cookies = req.headers.cookie ?? '';
  for (const part of cookies.split(';')) {
    const [name, value] = part.trim().split('=');
    if (name !== COOKIE_NAME || !value) continue;
    const dot = value.lastIndexOf('.');
    if (dot === -1) continue;
    const identity = value.slice(0, dot);
    if (value.slice(dot + 1) === sign(identity)) return identity;
  }
  return null;
}

/** Discord user id of the signed-in player, or null (legacy admin ≠ player). */
export function playerId(req: Request): string | null {
  const identity = authedIdentity(req);
  return identity && identity !== LEGACY_IDENTITY ? identity : null;
}

// ---------------------------------------------------------------------------
// CSRF — stateless, session-bound token
//
// Derived from the signing key + the session identity, so it needs no server
// storage (same philosophy as the rest of the app). An attacker on another
// origin can't read the victim's identity-bound token, so a forged cross-site
// POST fails validation. Anonymous callers get an identity-empty token, but
// their writes are redirected to login before they touch anything anyway.
// ---------------------------------------------------------------------------

export function csrfToken(req: Request): string {
  const identity = authedIdentity(req) ?? '';
  return crypto.createHmac('sha256', panelConfig.signingKey).update(`csrf:${identity}`).digest('hex').slice(0, 32);
}

/** Hidden form field carrying the CSRF token — drop into every POST form. */
export function csrfField(req: Request): string {
  return `<input type="hidden" name="_csrf" value="${csrfToken(req)}">`;
}

/** Constant-time check that the submitted token matches the session's. */
export function verifyCsrf(req: Request): boolean {
  const provided = String((req.body as Record<string, unknown> | undefined)?._csrf ?? '');
  const expected = csrfToken(req);
  if (provided.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
}

export function oauthConfigured(): boolean {
  return Boolean(panelConfig.clientSecret);
}

function redirectUri(): string {
  return `${panelConfig.publicUrl}/auth/callback`;
}

// One-time CSRF states, mapping state -> { at, next }
const oauthStates = new Map<string, { at: number; next: string }>();

function safeNext(raw: unknown): string {
  const next = String(raw ?? '/');
  return next.startsWith('/') && !next.startsWith('//') ? next : '/';
}

export function authRouter(): Router {
  const router = express.Router();

  router.get('/auth/discord', (req: Request, res: Response) => {
    if (!oauthConfigured()) {
      res.status(503).send('Discord login is not configured — set DISCORD_CLIENT_SECRET in .env.');
      return;
    }
    const state = crypto.randomBytes(24).toString('hex');
    oauthStates.set(state, { at: Date.now(), next: safeNext(req.query.next) });
    for (const [key, entry] of oauthStates) if (Date.now() - entry.at > 10 * 60_000) oauthStates.delete(key);
    res.redirect(
      `https://discord.com/oauth2/authorize?client_id=${config.clientId}` +
        `&redirect_uri=${encodeURIComponent(redirectUri())}` +
        `&response_type=code&scope=identify&state=${state}&prompt=none`,
    );
  });

  router.get('/auth/callback', async (req: Request, res: Response) => {
    try {
      const code = String(req.query.code ?? '');
      const entry = oauthStates.get(String(req.query.state ?? ''));
      oauthStates.delete(String(req.query.state ?? ''));
      if (!code || !entry) {
        res.status(400).send('OAuth state mismatch — <a href="/">go back</a> and try again.');
        return;
      }

      const tokenResponse = await fetch('https://discord.com/api/oauth2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: config.clientId,
          client_secret: panelConfig.clientSecret!,
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri(),
        }),
      });
      if (!tokenResponse.ok) {
        res.status(401).send(`Discord token exchange failed (${tokenResponse.status}). <a href="/">Back</a>`);
        return;
      }
      const token = (await tokenResponse.json()) as { access_token: string };
      const meResponse = await fetch('https://discord.com/api/users/@me', {
        headers: { Authorization: `Bearer ${token.access_token}` },
      });
      if (!meResponse.ok) {
        res.status(401).send('Could not fetch your Discord account. <a href="/">Back</a>');
        return;
      }
      const me = (await meResponse.json()) as { id: string };

      res.setHeader('Set-Cookie', sessionCookie(me.id));
      res.redirect(entry.next);
    } catch (err) {
      console.error('OAuth callback error:', err);
      res.status(500).send('OAuth error — check the bot logs. <a href="/">Back</a>');
    }
  });

  // Break-glass admin login (only active if ADMIN_PANEL_SECRET is set)
  router.post('/login', (req: Request, res: Response) => {
    if (panelConfig.secret && req.body.secret === panelConfig.secret) {
      res.setHeader('Set-Cookie', sessionCookie(LEGACY_IDENTITY));
      res.redirect('/admin');
    } else {
      res.status(401).send('Wrong secret. <a href="/admin">Back</a>');
    }
  });

  router.get('/logout', (_req: Request, res: Response) => {
    res.setHeader('Set-Cookie', `${COOKIE_NAME}=; HttpOnly; Path=/; Max-Age=0`);
    res.redirect('/');
  });

  return router;
}
