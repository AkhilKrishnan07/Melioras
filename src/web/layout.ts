// Shared layout for the player-facing site: clean, minimal, light.
import { RARITIES } from '../lib/rarity';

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

const CSS = `
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", sans-serif;
         background: #fafbfc; color: #1a1d24; line-height: 1.6; }
  a { color: #5865f2; text-decoration: none; }
  a:hover { text-decoration: underline; }
  nav { position: sticky; top: 0; background: rgba(255,255,255,0.92); backdrop-filter: blur(8px);
        border-bottom: 1px solid #e6e8ee; z-index: 10; }
  nav .inner { max-width: 1080px; margin: 0 auto; padding: 14px 20px; display: flex; align-items: center; gap: 22px; }
  nav .brand { font-weight: 800; font-size: 1.05rem; color: #1a1d24; }
  nav .brand:hover { text-decoration: none; }
  nav .spacer { flex: 1; }
  nav a.link { color: #4b5163; font-weight: 500; font-size: 0.95rem; }
  main { max-width: 1080px; margin: 0 auto; padding: 32px 20px 80px; }
  h1 { font-size: 1.9rem; letter-spacing: -0.02em; margin: 0.4em 0; }
  h2 { font-size: 1.25rem; letter-spacing: -0.01em; margin-top: 2.2em; padding-bottom: 6px; border-bottom: 1px solid #e6e8ee; }
  h3 { font-size: 1.02rem; margin-bottom: 0.3em; }
  .muted { color: #6b7280; }
  .small { font-size: 0.88rem; }
  .btn { display: inline-block; background: #5865f2; color: #fff; border: 0; border-radius: 10px;
         padding: 11px 22px; font-size: 0.98rem; font-weight: 600; cursor: pointer; }
  .btn:hover { background: #4752c4; text-decoration: none; }
  .btn.ghost { background: #fff; color: #1a1d24; border: 1px solid #d6d9e0; }
  .btn.big { padding: 14px 30px; font-size: 1.08rem; }
  .panel { background: #fff; border: 1px solid #e6e8ee; border-radius: 14px; padding: 20px 24px; margin: 14px 0; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 14px; }
  .mini { background: #fff; border: 1px solid #e6e8ee; border-top: 4px solid var(--rar, #8e9aa4);
          border-radius: 12px; padding: 14px 16px; display: block; color: inherit; }
  .mini:hover { text-decoration: none; border-color: #c9cdd8; border-top-color: var(--rar); box-shadow: 0 2px 10px rgba(20,20,40,0.06); }
  .mini .name { font-weight: 700; }
  .mini .meta { color: #6b7280; font-size: 0.85rem; margin-top: 2px; }
  .chip { display: inline-block; padding: 1px 9px; border-radius: 999px; font-size: 0.75rem; font-weight: 700;
          color: #fff; background: var(--rar, #8e9aa4); vertical-align: middle; }
  .stat-row { display: flex; gap: 12px; flex-wrap: wrap; }
  .stat { background: #fff; border: 1px solid #e6e8ee; border-radius: 12px; padding: 12px 20px; }
  .stat b { font-size: 1.25rem; display: block; }
  table { width: 100%; border-collapse: collapse; background: #fff; border: 1px solid #e6e8ee; border-radius: 12px; overflow: hidden; }
  th, td { text-align: left; padding: 9px 14px; border-bottom: 1px solid #eef0f4; font-size: 0.93rem; }
  th { background: #f4f5f8; font-size: 0.85rem; text-transform: uppercase; letter-spacing: 0.04em; color: #6b7280; }
  tr:last-child td { border-bottom: 0; }
  .toc { display: flex; flex-wrap: wrap; gap: 8px; margin: 16px 0; }
  .toc a { background: #fff; border: 1px solid #e6e8ee; border-radius: 999px; padding: 5px 14px; font-size: 0.87rem; color: #4b5163; }
  .toc a:hover { border-color: #5865f2; color: #5865f2; text-decoration: none; }
  .hero { text-align: center; padding: 56px 0 30px; }
  .hero h1 { font-size: 2.6rem; }
  .hero p { font-size: 1.12rem; color: #4b5163; max-width: 640px; margin: 0 auto 26px; }
  .cardimg { max-width: 100%; border-radius: 14px; }
  .callout { border-left: 4px solid #5865f2; background: #f2f4ff; border-radius: 0 10px 10px 0; padding: 12px 18px; margin: 14px 0; }
  .error { border-left-color: #e8425a; background: #fdf1f3; }
  .pager { display: flex; gap: 10px; align-items: center; margin: 18px 0; }
  footer { border-top: 1px solid #e6e8ee; margin-top: 60px; padding: 24px 20px; text-align: center; color: #9aa0b0; font-size: 0.85rem; }
  @media (max-width: 640px) { nav .inner { gap: 12px; } .hero h1 { font-size: 1.9rem; } }
`;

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
<title>${esc(title)} · Meliora TCG</title><style>${CSS}</style></head><body>
<nav><div class="inner">
  <a class="brand" href="/">✦ Meliora TCG</a>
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
