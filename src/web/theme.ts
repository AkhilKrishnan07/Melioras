// "Stardust Void" — the one shared theme for BOTH the player site
// (src/web/layout.ts) and the admin panel (src/panel/server.ts). Every page is
// server-rendered HTML with this single stylesheet inlined; there is no build
// step, so keep it dependency-free. Class vocabulary intentionally covers both
// surfaces (.panel/.grid/.mini/.hero = player, .card/.pill/form.inline =
// admin) — restyle here, never fork per-surface CSS again.
//
// Accent constants (#3ecf6e ok · #e8425a danger · #e8b83e warn · #5865f2
// blurple) are ALSO hardcoded in inline style="" attributes across player.ts
// and panel/server.ts — if you change them here, grep for the hex codes.

/** Google Fonts (Outfit) with preconnect; every rule falls back to system-ui. */
export const FONT_LINKS = `<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Outfit:wght@400;500;600;700;800&display=swap" rel="stylesheet">`;

export const THEME_CSS = `
  :root {
    --bg: #0b0d17;
    --surface: #151929;
    --surface-2: #1a1f33;
    --border: #272d47;
    --border-hi: #3d4570;
    --text: #e9ebf8;
    --muted: #98a0bf;
    --accent: #7c6bff;
    --accent-2: #5865f2;
    --gold: #f2c66d;
    --ok: #3ecf6e;
    --danger: #e8425a;
    --warn: #e8b83e;
    color-scheme: dark;
  }
  * { box-sizing: border-box; }
  html { scrollbar-color: #2c3350 var(--bg); }
  body {
    margin: 0; color: var(--text); line-height: 1.6;
    font-family: 'Outfit', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    background: var(--bg);
    background-image:
      radial-gradient(1100px 500px at 15% -10%, rgba(124,107,255,0.16), transparent 60%),
      radial-gradient(900px 480px at 90% 0%, rgba(88,101,242,0.13), transparent 55%),
      radial-gradient(700px 420px at 70% 100%, rgba(242,198,109,0.05), transparent 60%);
    background-attachment: fixed;
    min-height: 100vh;
  }
  ::selection { background: rgba(124,107,255,0.45); }
  a { color: #9fa8ff; text-decoration: none; }
  a:hover { color: #c3c9ff; text-decoration: underline; }
  h1, h2, h3 { color: #fff; font-weight: 700; }
  h1 { font-size: 1.9rem; letter-spacing: -0.02em; margin: 0.4em 0; }
  h2 { font-size: 1.22rem; letter-spacing: -0.01em; margin-top: 2.1em; padding-bottom: 8px; border-bottom: 1px solid var(--border); }
  h3 { font-size: 1.02rem; margin-bottom: 0.3em; }
  hr { border: 0; border-top: 1px solid var(--border); }
  code { background: rgba(124,107,255,0.12); border: 1px solid var(--border); border-radius: 6px; padding: 1px 6px; font-size: 0.9em; }
  .muted { color: var(--muted); }
  .small { font-size: 0.88rem; }

  /* --- nav shell (player + admin) ------------------------------------- */
  nav { position: sticky; top: 0; z-index: 10; background: rgba(11,13,23,0.78);
        backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px); border-bottom: 1px solid var(--border); }
  nav .inner { max-width: 1080px; margin: 0 auto; padding: 13px 20px; display: flex; align-items: center; gap: 20px; flex-wrap: wrap; }
  nav .brand { font-weight: 800; font-size: 1.06rem; color: #fff; letter-spacing: 0.01em; }
  nav .brand .star { color: var(--gold); text-shadow: 0 0 12px rgba(242,198,109,0.7); }
  nav .brand:hover { text-decoration: none; }
  nav .spacer { flex: 1; }
  nav a.link { color: var(--muted); font-weight: 500; font-size: 0.94rem; }
  nav a.link:hover { color: #fff; text-decoration: none; }
  .admin-tag { background: linear-gradient(135deg, var(--warn), #f2a13e); color: #14151a; font-size: 0.68rem;
               font-weight: 800; letter-spacing: 0.08em; border-radius: 999px; padding: 2px 10px; }
  main { max-width: 1080px; margin: 0 auto; padding: 30px 20px 80px; }
  footer { border-top: 1px solid var(--border); margin-top: 60px; padding: 24px 20px; text-align: center; color: #6b7390; font-size: 0.85rem; }

  /* --- buttons --------------------------------------------------------- */
  button, .btn {
    display: inline-block; border: 0; border-radius: 10px; cursor: pointer; color: #fff;
    background: linear-gradient(135deg, var(--accent), var(--accent-2));
    padding: 8px 16px; font-size: 0.93rem; font-weight: 600; font-family: inherit;
    box-shadow: 0 3px 14px rgba(100,96,255,0.28); transition: transform 0.12s ease, box-shadow 0.12s ease, filter 0.12s ease;
  }
  .btn { padding: 11px 22px; font-size: 0.98rem; }
  button:hover, .btn:hover { filter: brightness(1.12); transform: translateY(-1px); box-shadow: 0 5px 20px rgba(100,96,255,0.4); text-decoration: none; color: #fff; }
  button:active, .btn:active { transform: translateY(0); }
  .btn.big { padding: 14px 30px; font-size: 1.08rem; }
  .btn.ghost, button.ghost { background: rgba(124,107,255,0.08); color: var(--text); border: 1px solid var(--border-hi); box-shadow: none; }
  .btn.ghost:hover, button.ghost:hover { border-color: var(--accent); color: #fff; }
  button.danger { background: linear-gradient(135deg, #f0566c, var(--danger)); box-shadow: 0 3px 14px rgba(232,66,90,0.3); }
  button.ok { background: linear-gradient(135deg, #52dd82, var(--ok)); color: #0c1a10; box-shadow: 0 3px 14px rgba(62,207,110,0.28); }

  /* --- forms ------------------------------------------------------------ */
  input, select, textarea {
    background: #101323; color: var(--text); border: 1px solid #2c3350; border-radius: 10px;
    padding: 8px 12px; margin: 2px 4px 2px 0; font-size: 0.93rem; font-family: inherit;
  }
  input:focus, select:focus, textarea:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px rgba(124,107,255,0.22); }
  input::placeholder { color: #5d6484; }
  form.inline { display: inline; }

  /* --- surfaces (.panel = player, .card = admin) ------------------------ */
  .panel, .card {
    background: linear-gradient(180deg, var(--surface-2), var(--surface));
    border: 1px solid var(--border); border-radius: 16px; padding: 20px 24px; margin: 14px 0;
    box-shadow: inset 0 1px 0 rgba(255,255,255,0.04), 0 6px 24px rgba(0,0,0,0.25);
  }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 14px; }
  .mini {
    background: linear-gradient(180deg, var(--surface-2), var(--surface));
    border: 1px solid var(--border); border-top: 4px solid var(--rar, #8e9aa4);
    border-radius: 14px; padding: 14px 16px; display: block; color: inherit;
    transition: transform 0.14s ease, box-shadow 0.14s ease, border-color 0.14s ease;
  }
  .mini:hover { text-decoration: none; color: inherit; transform: translateY(-3px);
                border-color: var(--border-hi); border-top-color: var(--rar);
                box-shadow: 0 10px 28px rgba(0,0,0,0.4), 0 0 22px color-mix(in srgb, var(--rar, #8e9aa4) 28%, transparent); }
  .mini .name { font-weight: 700; color: #fff; }
  .mini .meta { color: var(--muted); font-size: 0.85rem; margin-top: 2px; }
  .stat-row { display: flex; gap: 12px; flex-wrap: wrap; }
  .stat { background: linear-gradient(180deg, var(--surface-2), var(--surface)); border: 1px solid var(--border); border-radius: 14px; padding: 12px 20px; }
  .stat b { font-size: 1.3rem; display: block; color: #fff; }

  /* --- badges ----------------------------------------------------------- */
  .chip { display: inline-block; padding: 1px 9px; border-radius: 999px; font-size: 0.75rem; font-weight: 700;
          color: #fff; background: var(--rar, #8e9aa4); vertical-align: middle; text-shadow: 0 1px 2px rgba(0,0,0,0.4); }
  .pill { display: inline-block; padding: 2px 10px; border-radius: 999px; font-size: 0.8rem; font-weight: 700; }
  .on { background: var(--ok); color: #0c1a10; }
  .off { background: #343a54; color: #aab1cf; }

  /* --- tables ----------------------------------------------------------- */
  table { width: 100%; border-collapse: collapse; background: var(--surface); border: 1px solid var(--border); border-radius: 12px; overflow: hidden; }
  th, td { text-align: left; padding: 9px 14px; border-bottom: 1px solid #20263d; font-size: 0.92rem; }
  th { background: #1a1f36; font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); }
  tr:last-child td { border-bottom: 0; }
  tbody tr:hover td, table tr:hover td { background: rgba(124,107,255,0.05); }

  /* --- player-page furniture -------------------------------------------- */
  .toc { display: flex; flex-wrap: wrap; gap: 8px; margin: 16px 0; }
  .toc a { background: rgba(124,107,255,0.07); border: 1px solid var(--border); border-radius: 999px; padding: 5px 14px; font-size: 0.87rem; color: var(--muted); }
  .toc a:hover { border-color: var(--accent); color: #fff; text-decoration: none; }
  .hero { text-align: center; padding: 56px 0 30px; }
  .hero h1 { font-size: 2.9rem; font-weight: 800; letter-spacing: -0.03em; margin-bottom: 0.25em;
             background: linear-gradient(100deg, #fff 10%, #b7a8ff 45%, var(--gold) 95%);
             -webkit-background-clip: text; background-clip: text; -webkit-text-fill-color: transparent; }
  .hero p { font-size: 1.12rem; color: var(--muted); max-width: 640px; margin: 0 auto 26px; }
  .cardimg { max-width: 100%; border-radius: 14px; box-shadow: 0 10px 34px rgba(0,0,0,0.45); }
  .callout { border-left: 4px solid var(--accent); background: rgba(124,107,255,0.1); border-radius: 0 10px 10px 0; padding: 12px 18px; margin: 14px 0; }
  .error { border-left-color: var(--danger); background: rgba(232,66,90,0.1); }
  .pager { display: flex; gap: 10px; align-items: center; margin: 18px 0; }

  @media (max-width: 640px) { nav .inner { gap: 12px; } .hero h1 { font-size: 2rem; } main { padding-top: 20px; } }
`;
