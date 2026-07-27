import 'dotenv/config';
import * as path from 'path';

// Bot profiles: set BOT_PROFILE=TESTER_1 to run against a SEPARATE Discord
// Application (its own bot token, Client ID, Client Secret) for testing
// before changes go live on the real bot. Profiled vars are named
// <BASE>_<PROFILE>, e.g. DISCORD_TOKEN_TESTER_1.
//
// Deliberately no fallback to the base var for token/clientId — if you set
// BOT_PROFILE, forgetting the matching credential is a hard error rather
// than silently testing against production.
const profile = process.env.BOT_PROFILE?.trim() || null;

function requiredForProfile(base: string): string {
  const key = profile ? `${base}_${profile}` : base;
  const value = process.env[key];
  if (!value) {
    throw new Error(
      profile
        ? `Missing ${key} in .env — BOT_PROFILE=${profile} needs its own ${key} (it never falls back to ${base}, so a test run can't accidentally use the real bot's credentials).`
        : `Missing required environment variable ${base}. Copy .env.example to .env and fill it in.`,
    );
  }
  return value;
}

/** Profiled value if present, else the base var — for things safe to share (test guild, admins). */
function optionalWithFallback(base: string): string | null {
  const key = profile ? `${base}_${profile}` : base;
  return process.env[key] || process.env[base] || null;
}

export const config = {
  profile,
  token: requiredForProfile('DISCORD_TOKEN'),
  clientId: requiredForProfile('DISCORD_CLIENT_ID'),
  devGuildId: optionalWithFallback('DEV_GUILD_ID'),
  // Bot admins (comma-separated Discord user IDs): may use /setup in any
  // server regardless of server permissions. Shared across profiles — it's
  // an allowlist of trusted Discord USERS, not tied to a bot application.
  botAdmins: new Set(
    (process.env.BOT_ADMINS ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean),
  ),
  // Tighter allowlist within BOT_ADMINS: who can view the admin audit log
  // (who-did-what on the panel). Deliberately separate from BOT_ADMINS so
  // ordinary admins can't quietly read the log of their own actions being
  // watched. Falls back to BOT_ADMINS if unset, so a fresh setup isn't
  // locked out of its own audit trail.
  superAdmins: new Set(
    (process.env.SUPER_ADMINS ?? process.env.BOT_ADMINS ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean),
  ),
};

export function isBotAdmin(userId: string): boolean {
  return config.botAdmins.has(userId);
}

export function isSuperAdmin(userId: string): boolean {
  return config.superAdmins.has(userId);
}

// Web admin panel. Login is via Discord OAuth — only accounts in BOT_ADMINS
// get in. Enabled once a client secret is set (dev portal → OAuth2); also
// register `<PANEL_PUBLIC_URL>/auth/callback` as a redirect URI there.
// Binds to localhost by default — put a reverse proxy with TLS in front
// before ever exposing it publicly.
//
// The optional ADMIN_PANEL_SECRET only adds a break-glass fallback login; it
// is NOT needed for normal Discord-based access. Session cookies are signed
// with a key derived from the bot's own credentials, so no separate secret is
// required.
const panelPort = Number(process.env.PANEL_PORT ?? process.env.PORT ?? 3117);
const clientSecret = optionalWithFallback('DISCORD_CLIENT_SECRET');

// Public base URL for OAuth redirects. Precedence:
//   1. PANEL_PUBLIC_URL — explicit override (any host).
//   2. RAILWAY_PUBLIC_DOMAIN — auto-injected by Railway once a domain exists,
//      so hosting there "just works" with no manual URL config.
//   3. localhost — local dev fallback.
function resolvePublicUrl(): string {
  if (process.env.PANEL_PUBLIC_URL) return process.env.PANEL_PUBLIC_URL.replace(/\/$/, '');
  if (process.env.RAILWAY_PUBLIC_DOMAIN) return `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`;
  return `http://127.0.0.1:${panelPort}`;
}

export const panelConfig = {
  secret: process.env.ADMIN_PANEL_SECRET || null,
  // Stable per-deployment signing key — survives restarts, needs no config.
  signingKey: process.env.ADMIN_PANEL_SECRET || clientSecret || config.token || 'insecure-dev-signing-key',
  port: panelPort,
  host: process.env.PANEL_HOST || '0.0.0.0',
  clientSecret,
  publicUrl: resolvePublicUrl(),
};

/** The panel runs if Discord OAuth is configured (or a fallback secret is set). */
export const panelEnabled = Boolean(panelConfig.clientSecret || panelConfig.secret);

// Automated backups (see src/lib/backup.ts). A full JSON snapshot of every
// table is taken on a tiered schedule (daily → weekly → monthly → half-yearly
// → yearly) and written to a persistent VOLUME (BACKUP_DIR) and, if S3 creds
// are set, mirrored OFF-SITE to any S3-compatible bucket (AWS S3, Cloudflare
// R2, Backblaze B2). On Railway the local FS is ephemeral — point BACKUP_DIR at
// a mounted volume and/or configure S3, or backups won't survive a redeploy.
export const backupConfig = {
  enabled: (process.env.BACKUP_ENABLED ?? 'true') !== 'false',
  dir: process.env.BACKUP_DIR || path.join(process.cwd(), 'backups'),
  s3: {
    endpoint: (process.env.BACKUP_S3_ENDPOINT || '').replace(/\/$/, ''), // e.g. https://<acct>.r2.cloudflarestorage.com
    region: process.env.BACKUP_S3_REGION || 'auto',
    bucket: process.env.BACKUP_S3_BUCKET || '',
    accessKey: process.env.BACKUP_S3_ACCESS_KEY || '',
    secretKey: process.env.BACKUP_S3_SECRET_KEY || '',
    prefix: (process.env.BACKUP_S3_PREFIX || 'backups').replace(/^\/|\/$/g, ''),
  },
};

/** True when S3/R2 off-site mirroring is fully configured. */
export const backupS3Enabled = Boolean(
  backupConfig.s3.endpoint && backupConfig.s3.bucket && backupConfig.s3.accessKey && backupConfig.s3.secretKey,
);
