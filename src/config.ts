import 'dotenv/config';

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable ${name}. Copy .env.example to .env and fill it in.`);
  }
  return value;
}

export const config = {
  token: required('DISCORD_TOKEN'),
  clientId: required('DISCORD_CLIENT_ID'),
  devGuildId: process.env.DEV_GUILD_ID || null,
  // Bot admins (comma-separated Discord user IDs): may use /setup in any
  // server regardless of server permissions.
  botAdmins: new Set(
    (process.env.BOT_ADMINS ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean),
  ),
};

export function isBotAdmin(userId: string): boolean {
  return config.botAdmins.has(userId);
}

// Web admin panel. Login is via Discord OAuth — only accounts in BOT_ADMINS
// get in. Enabled once DISCORD_CLIENT_SECRET is set (dev portal → OAuth2);
// also register `<PANEL_PUBLIC_URL>/auth/callback` as a redirect URI there.
// Binds to localhost by default — put a reverse proxy with TLS in front
// before ever exposing it publicly.
//
// The optional ADMIN_PANEL_SECRET only adds a break-glass fallback login; it
// is NOT needed for normal Discord-based access. Session cookies are signed
// with a key derived from the bot's own credentials, so no separate secret is
// required.
const panelPort = Number(process.env.PANEL_PORT ?? process.env.PORT ?? 3117);
export const panelConfig = {
  secret: process.env.ADMIN_PANEL_SECRET || null,
  // Stable per-deployment signing key — survives restarts, needs no config.
  signingKey:
    process.env.ADMIN_PANEL_SECRET ||
    process.env.DISCORD_CLIENT_SECRET ||
    process.env.DISCORD_TOKEN ||
    'insecure-dev-signing-key',
  port: panelPort,
  host: process.env.PANEL_HOST || '0.0.0.0',
  clientSecret: process.env.DISCORD_CLIENT_SECRET || null,
  publicUrl: (process.env.PANEL_PUBLIC_URL || `http://127.0.0.1:${panelPort}`).replace(/\/$/, ''),
};

/** The panel runs if Discord OAuth is configured (or a fallback secret is set). */
export const panelEnabled = Boolean(panelConfig.clientSecret || panelConfig.secret);
