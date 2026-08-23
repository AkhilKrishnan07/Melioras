// Shared layout for the player-facing site. All styling comes from the
// "Stardust Void" theme (src/web/theme.ts), shared with the admin panel.
import { RARITIES } from '../lib/rarity';
import { FONT_LINKS, THEME_CSS } from './theme';

export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function rarityColor(rarity: string): string {
  return RARITIES[rarity as keyof typeof RARITIES]?.frame ?? '#8e9aa4';
}

/** "3 days ago" / "just now" — no external deps, good enough for history logs. */
export function timeAgo(date: Date): string {
  const seconds = Math.floor((Date.now() - date.getTime()) / 1000);
  const steps: [number, string][] = [
    [31536000, 'year'],
    [2592000, 'month'],
    [86400, 'day'],
    [3600, 'hour'],
    [60, 'minute'],
  ];
  for (const [secs, label] of steps) {
    const count = Math.floor(seconds / secs);
    if (count >= 1) return `${count} ${label}${count === 1 ? '' : 's'} ago`;
  }
  return seconds < 5 ? 'just now' : `${seconds}s ago`;
}

const CSS = THEME_CSS;

export interface PageUser {
  id: string;
  username: string;
}

/**
 * Shared page shell. `script` is an optional inline <script> body injected
 * before </body> — used for small progressive enhancements (the ranked live
 * panel poller, collection filter auto-submit). The server-rendered HTML must
 * always work with zero JS; scripts only enhance it.
 */
export function playerPage(title: string, body: string, user: PageUser | null, script?: string): string {
  const account = user
    ? `<a class="link" href="/me">@${esc(user.username)}</a> <a class="link" href="/logout">Sign out</a>`
    : `<a class="link" href="/auth/discord?next=/me">Sign in with Discord</a>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · Meliora TCG</title>${FONT_LINKS}<style>${CSS}</style></head><body>
<nav><div class="inner">
  <a class="brand" href="/"><span class="star">✦</span> Meliora TCG</a>
  <a class="link" href="/guide">Guide</a>
  <a class="link" href="/market">Market</a>
  <a class="link" href="/ranked">Ranked</a>
  <a class="link" href="/leaderboard">Leaderboard</a>
  <a class="link" href="/clan">Clans</a>
  <a class="link" href="/trade">Trade</a>
  <a class="link" href="/battle">Battle</a>
  <a class="link" href="/cosmetics">Cosmetics</a>
  <a class="link" href="/me">Collection</a>
  <a class="link" href="/wish">Wish</a>
  <span class="spacer"></span>
  ${account}
</div></nav>
<main>${body}</main>
<footer>Meliora — an anime trading card game for Discord · <a href="/guide">How to play</a></footer>
${script ? `<script>${script}</script>` : ''}
</body></html>`;
}
