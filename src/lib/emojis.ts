// Custom application emojis, drawn with canvas and uploaded automatically.
//
// App emojis belong to the bot application (up to 2000), render in every
// server, and cost no guild emoji slots. On ready, every shard fetches the
// existing set; shard 0 creates any that are missing. All lookups fall back
// to unicode, so the bot never breaks if sync fails.
//
// To add one: draw it in drawEmoji(), add a fallback below, use appEmoji().
// Note: custom emojis render in embed DESCRIPTIONS, FIELDS, and BUTTONS —
// not in embed titles or footers (Discord limitation). Use unicode there.
import { createCanvas, SKRSContext2D } from '@napi-rs/canvas';
import { Client } from 'discord.js';
import { rarityInfo, RARITIES } from './rarity';

const FALLBACKS: Record<string, string> = {
  ticket: '🎟️',
  stardust: '✨',
  gem: '💎',
  rar_c: RARITIES.c.emoji,
  rar_r: RARITIES.r.emoji,
  rar_sr: RARITIES.sr.emoji,
  rar_ssr: RARITIES.ssr.emoji,
  rar_ur: RARITIES.ur.emoji,
};

const cache = new Map<string, string>(); // name -> "<:name:id>"

/** Custom emoji mention for `name`, or its unicode fallback. */
export function appEmoji(name: keyof typeof FALLBACKS | string): string {
  return cache.get(name) ?? FALLBACKS[name] ?? '❔';
}

/** Rarity badge emoji (custom chip if synced, unicode circle otherwise). */
export function rarityEmoji(rarity: string): string {
  return appEmoji(`rar_${rarityInfo(rarity).key}`);
}

export async function syncAppEmojis(client: Client<true>): Promise<void> {
  try {
    const existing = await client.application.emojis.fetch();
    for (const emoji of existing.values()) {
      if (emoji.name) cache.set(emoji.name, emoji.toString());
    }

    // Only one shard should create missing emojis
    if (!(client.shard?.ids ?? [0]).includes(0)) return;

    for (const name of Object.keys(FALLBACKS)) {
      if (cache.has(name)) continue;
      const created = await client.application.emojis.create({ attachment: drawEmoji(name), name });
      cache.set(name, created.toString());
      console.log(`Created app emoji :${name}:`);
    }
  } catch (err) {
    console.error('App emoji sync failed (using unicode fallbacks):', err);
  }
}

// ---------------------------------------------------------------------------
// Emoji artwork — 128×128 transparent PNGs
// ---------------------------------------------------------------------------

function drawEmoji(name: string): Buffer {
  const canvas = createCanvas(128, 128);
  const ctx = canvas.getContext('2d');

  if (name === 'ticket') drawTicket(ctx);
  else if (name === 'stardust') drawSparkle(ctx);
  else if (name === 'gem') drawGem(ctx);
  else if (name.startsWith('rar_')) drawRarityChip(ctx, name.slice(4));

  return canvas.toBuffer('image/png');
}

function drawTicket(ctx: SKRSContext2D): void {
  ctx.fillStyle = '#f39c12';
  roundRect(ctx, 12, 34, 104, 60, 12);
  ctx.fill();
  // Punched semicircle notches on both ends
  ctx.globalCompositeOperation = 'destination-out';
  for (const cx of [12, 116]) {
    ctx.beginPath();
    ctx.arc(cx, 64, 10, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalCompositeOperation = 'source-over';
  // Perforated stub line
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
  ctx.lineWidth = 3;
  ctx.setLineDash([6, 6]);
  ctx.beginPath();
  ctx.moveTo(88, 40);
  ctx.lineTo(88, 88);
  ctx.stroke();
  ctx.setLineDash([]);
  // Star on the main stub
  drawStarShape(ctx, 50, 64, 16, '#ffffff');
}

function drawSparkle(ctx: SKRSContext2D): void {
  fourPointStar(ctx, 60, 68, 52, '#f2c530');
  fourPointStar(ctx, 98, 30, 20, '#ffe9a0');
}

function fourPointStar(ctx: SKRSContext2D, cx: number, cy: number, r: number, color: string): void {
  const inner = r * 0.28;
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const radius = i % 2 === 0 ? r : inner;
    const angle = (Math.PI / 4) * i - Math.PI / 2;
    const px = cx + radius * Math.cos(angle);
    const py = cy + radius * Math.sin(angle);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

function drawGem(ctx: SKRSContext2D): void {
  // Body
  ctx.beginPath();
  ctx.moveTo(40, 30);
  ctx.lineTo(88, 30);
  ctx.lineTo(114, 58);
  ctx.lineTo(64, 110);
  ctx.lineTo(14, 58);
  ctx.closePath();
  ctx.fillStyle = '#3ec6ea';
  ctx.fill();
  // Top facet
  ctx.beginPath();
  ctx.moveTo(40, 30);
  ctx.lineTo(88, 30);
  ctx.lineTo(64, 58);
  ctx.closePath();
  ctx.fillStyle = '#8fe3f7';
  ctx.fill();
  // Facet lines
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.7)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(14, 58);
  ctx.lineTo(114, 58);
  ctx.moveTo(64, 58);
  ctx.lineTo(64, 110);
  ctx.stroke();
}

function drawRarityChip(ctx: SKRSContext2D, rarity: string): void {
  const info = rarityInfo(rarity);
  ctx.fillStyle = info.frame;
  roundRect(ctx, 12, 24, 104, 80, 20);
  ctx.fill();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.25)';
  roundRect(ctx, 12, 24, 104, 40, 20);
  ctx.fill();
  const label = info.short;
  ctx.font = `bold ${label.length >= 3 ? 40 : 52}px Arial, "DejaVu Sans", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.35)';
  ctx.lineWidth = 4;
  ctx.strokeText(label, 64, 66);
  ctx.fillText(label, 64, 66);
}

function drawStarShape(ctx: SKRSContext2D, cx: number, cy: number, r: number, color: string): void {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const radius = i % 2 === 0 ? r : r * 0.45;
    const angle = (Math.PI / 5) * i - Math.PI / 2;
    const px = cx + radius * Math.cos(angle);
    const py = cy + radius * Math.sin(angle);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

function roundRect(ctx: SKRSContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
