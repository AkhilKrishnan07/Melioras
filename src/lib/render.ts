import { createCanvas, loadImage, SKRSContext2D } from '@napi-rs/canvas';
import * as fs from 'fs';
import * as path from 'path';
import { conditionInfo } from './condition';
import { frameInfo } from './cosmetics';
import { parseMorph } from './morph';
import { rarityInfo } from './rarity';

export const CARD_WIDTH = 300;
export const CARD_HEIGHT = 420;
const GAP = 20;

// Font stack covers Windows (Arial), most Linux distros (DejaVu), and a
// generic fallback so Docker images render text too.
function font(sizePx: number, weight = 'bold'): string {
  return `${weight} ${sizePx}px Arial, "DejaVu Sans", sans-serif`;
}

export interface RenderableCard {
  slug: string;
  name: string;
  series: string;
  rarity: string;
  printNumber?: number; // displayed as Mazoku-style version, e.g. "v4"
  condition?: string; // shows condition stars when present
  level?: number; // shows a Lv badge when above 1
  frameSlug?: string | null; // applied cosmetic frame (data/frames.json)
  dye?: RenderableDye | null; // applied dye paints the border with a pattern
  morph?: string | null; // color-variant transform applied to the WHOLE card, frame included
  art?: Buffer | null; // explicit image bytes; overrides the assets/cards/<slug> lookup (used to preview an un-downloaded portrait)
}

export interface RenderableDye {
  color: string;
  pattern: string; // solid | gradient | stripes | speckle | glow | dual | mystic
  mystic: boolean;
}

// ---------------------------------------------------------------------------
// Deterministic procedural art. Each character gets stable, unique artwork
// derived from its slug, so the bot works with zero image assets. Drop a real
// image at assets/cards/<slug>.png (or .jpg) and it is used automatically.
// ---------------------------------------------------------------------------

export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function findArtFile(slug: string): string | null {
  const dir = path.join(process.cwd(), 'assets', 'cards');
  for (const ext of ['.png', '.jpg', '.jpeg', '.webp']) {
    const file = path.join(dir, slug + ext);
    if (fs.existsSync(file)) return file;
  }
  return null;
}

/** Draw an image covering the target rect (center-cropped, like CSS object-fit: cover). */
async function drawCover(
  ctx: SKRSContext2D,
  src: string | Buffer,
  x: number,
  y: number,
  w: number,
  h: number,
): Promise<void> {
  const img = await loadImage(src);
  const scale = Math.max(w / img.width, h / img.height);
  const dw = img.width * scale;
  const dh = img.height * scale;
  ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

function drawProceduralArt(ctx: SKRSContext2D, slug: string, x: number, y: number, w: number, h: number): void {
  const rand = mulberry32(hashString(slug));
  const hue = Math.floor(rand() * 360);
  const hue2 = (hue + 40 + Math.floor(rand() * 60)) % 360;

  const grad = ctx.createLinearGradient(x, y, x + w, y + h);
  grad.addColorStop(0, `hsl(${hue}, 65%, 30%)`);
  grad.addColorStop(1, `hsl(${hue2}, 70%, 18%)`);
  ctx.fillStyle = grad;
  ctx.fillRect(x, y, w, h);

  // Bokeh-style translucent circles
  for (let i = 0; i < 14; i++) {
    const cx = x + rand() * w;
    const cy = y + rand() * h;
    const r = 10 + rand() * 60;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = `hsla(${(hue + rand() * 80) % 360}, 80%, ${45 + rand() * 30}%, ${0.08 + rand() * 0.12})`;
    ctx.fill();
  }

  // Diagonal light streaks
  for (let i = 0; i < 4; i++) {
    const sx = x + rand() * w;
    ctx.beginPath();
    ctx.moveTo(sx, y);
    ctx.lineTo(sx - h * 0.4, y + h);
    ctx.lineWidth = 6 + rand() * 20;
    ctx.strokeStyle = `hsla(${hue2}, 90%, 70%, ${0.04 + rand() * 0.06})`;
    ctx.stroke();
  }

  // Large monogram of the character's initials
  const initials = slug
    .split('-')
    .map((part) => part[0]?.toUpperCase() ?? '')
    .slice(0, 2)
    .join('');
  ctx.font = font(140);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.10)';
  ctx.fillText(initials, x + w / 2, y + h * 0.42);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
}

function fitFontSize(ctx: SKRSContext2D, text: string, maxWidth: number, startSize: number, weight = 'bold'): number {
  let size = startSize;
  ctx.font = font(size, weight);
  while (size > 11 && ctx.measureText(text).width > maxWidth) {
    size--;
    ctx.font = font(size, weight);
  }
  return size;
}

/** Render a single card image onto a context at (x, y). */
async function drawCard(ctx: SKRSContext2D, card: RenderableCard, x: number, y: number): Promise<void> {
  const info = rarityInfo(card.rarity);
  const border = 8;

  // Border precedence: dye pattern → frame gradient → rarity color
  const dye = card.dye ?? null;
  const frameDef = frameInfo(card.frameSlug);
  roundRect(ctx, x, y, CARD_WIDTH, CARD_HEIGHT, 16);
  if (dye) {
    ctx.save();
    ctx.clip(); // keep the pattern inside the rounded card shape
    paintDye(ctx, dye, x, y, CARD_WIDTH, CARD_HEIGHT);
    ctx.restore();
  } else {
    if (frameDef) {
      const grad = ctx.createLinearGradient(x, y, x, y + CARD_HEIGHT);
      grad.addColorStop(0, frameDef.colors[0]);
      grad.addColorStop(1, frameDef.colors[1]);
      ctx.fillStyle = grad;
    } else {
      ctx.fillStyle = info.frame;
    }
    ctx.fill();
  }

  // Art area (clipped inside frame)
  const ax = x + border;
  const ay = y + border;
  const aw = CARD_WIDTH - border * 2;
  const ah = CARD_HEIGHT - border * 2;
  ctx.save();
  roundRect(ctx, ax, ay, aw, ah, 10);
  ctx.clip();

  // Explicit art bytes (e.g. an import preview) win over the on-disk lookup.
  const artSource: string | Buffer | null = card.art ?? findArtFile(card.slug);
  if (artSource) {
    try {
      await drawCover(ctx, artSource, ax, ay, aw, ah);
    } catch {
      drawProceduralArt(ctx, card.slug, ax, ay, aw, ah);
    }
  } else {
    drawProceduralArt(ctx, card.slug, ax, ay, aw, ah);
  }

  // Bottom info panel
  const panelH = 104;
  const py = ay + ah - panelH;
  const panelGrad = ctx.createLinearGradient(ax, py, ax, ay + ah);
  panelGrad.addColorStop(0, 'rgba(10, 10, 14, 0)');
  panelGrad.addColorStop(0.35, 'rgba(10, 10, 14, 0.82)');
  panelGrad.addColorStop(1, 'rgba(10, 10, 14, 0.95)');
  ctx.fillStyle = panelGrad;
  ctx.fillRect(ax, py, aw, panelH);

  // Name
  const nameSize = fitFontSize(ctx, card.name, aw - 24, 24);
  ctx.font = font(nameSize);
  ctx.fillStyle = '#ffffff';
  ctx.fillText(card.name, ax + 12, py + 52);

  // Series
  const seriesSize = fitFontSize(ctx, card.series, aw - 24, 15, 'italic');
  ctx.font = font(seriesSize, 'italic');
  ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
  ctx.fillText(card.series, ax + 12, py + 74);

  // Rarity pill
  ctx.font = font(13);
  const rarityText = info.short.toUpperCase();
  const pillW = ctx.measureText(rarityText).width + 20;
  roundRect(ctx, ax + 12, py + 82, pillW, 20, 10);
  ctx.fillStyle = info.frame;
  ctx.fill();
  ctx.fillStyle = '#101014';
  ctx.fillText(rarityText, ax + 22, py + 97);

  // Condition stars next to the rarity pill (only for minted cards).
  // Drawn as vector paths — the ★ glyph is missing from many system fonts.
  if (card.condition) {
    const filled = (conditionInfo(card.condition).stars.match(/★/g) ?? []).length;
    for (let i = 0; i < 4; i++) {
      drawStar(ctx, ax + 12 + pillW + 18 + i * 18, py + 92, 7, i < filled);
    }
  }

  // Version badge (only for minted cards)
  if (card.printNumber !== undefined) {
    const printText = `v${card.printNumber}`;
    ctx.font = font(15);
    const badgeW = ctx.measureText(printText).width + 18;
    roundRect(ctx, ax + aw - badgeW - 10, ay + 10, badgeW, 26, 13);
    ctx.fillStyle = 'rgba(10, 10, 14, 0.75)';
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.fillText(printText, ax + aw - badgeW - 1, ay + 29);
  }

  // Level badge, top-left (only for trained cards)
  if (card.level && card.level > 1) {
    const levelText = `Lv${card.level}`;
    ctx.font = font(15);
    const badgeW = ctx.measureText(levelText).width + 18;
    roundRect(ctx, ax + 10, ay + 10, badgeW, 26, 13);
    ctx.fillStyle = 'rgba(10, 10, 14, 0.75)';
    ctx.fill();
    ctx.fillStyle = '#f2c530';
    ctx.fillText(levelText, ax + 19, ay + 29);
  }

  ctx.restore();

  // Default per-rarity frame. Every card wears the frame for its rarity unless
  // the owner applied a cosmetic frame or dye, which take over the border look
  // instead. This is what makes a UR read as a UR at a glance.
  if (!dye && !frameDef) {
    drawRarityFrame(ctx, card.rarity, x, y, CARD_WIDTH, CARD_HEIGHT);
  }

  // Custom frame artwork overlay: assets/frames/<slug>.png composited over
  // the entire card. This is the fully-flexible path for artist-made frames.
  if (frameDef) {
    const overlay = path.join(process.cwd(), 'assets', 'frames', `${frameDef.slug}.png`);
    if (fs.existsSync(overlay)) {
      try {
        const img = await loadImage(overlay);
        ctx.drawImage(img, x, y, CARD_WIDTH, CARD_HEIGHT);
      } catch {
        // bad overlay file — gradient border already drawn, so nothing lost
      }
    }
  }

  // Morphs recolor EVERYTHING drawn so far — art, panel, badges, and frame.
  if (card.morph) {
    applyMorph(ctx, x, y, CARD_WIDTH, CARD_HEIGHT, card.morph);
  }
}

/**
 * Pixel-level color transform for morph cards. Uses the CSS hue-rotate
 * matrix, then the abnormality pass. Works on the raw pixels, so it applies
 * uniformly to procedural art, real art, frames, and overlays alike.
 */
function applyMorph(ctx: SKRSContext2D, x: number, y: number, w: number, h: number, morph: string): void {
  const { hue, abnormality } = parseMorph(morph);
  const image = ctx.getImageData(x, y, w, h);
  const d = image.data;

  const rad = (hue * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);
  // CSS filter hue-rotate matrix coefficients
  const m = [
    0.213 + cosA * 0.787 - sinA * 0.213, 0.715 - cosA * 0.715 - sinA * 0.715, 0.072 - cosA * 0.072 + sinA * 0.928,
    0.213 - cosA * 0.213 + sinA * 0.143, 0.715 + cosA * 0.285 + sinA * 0.14, 0.072 - cosA * 0.072 - sinA * 0.283,
    0.213 - cosA * 0.213 - sinA * 0.787, 0.715 - cosA * 0.715 + sinA * 0.715, 0.072 + cosA * 0.928 + sinA * 0.072,
  ];

  const clamp = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v);

  for (let i = 0; i < d.length; i += 4) {
    let r = d[i];
    let g = d[i + 1];
    let b = d[i + 2];

    if (hue) {
      const nr = m[0] * r + m[1] * g + m[2] * b;
      const ng = m[3] * r + m[4] * g + m[5] * b;
      const nb = m[6] * r + m[7] * g + m[8] * b;
      r = nr;
      g = ng;
      b = nb;
    }

    if (abnormality === 'mono') {
      const gray = 0.299 * r + 0.587 * g + 0.114 * b;
      r = g = b = gray;
    } else if (abnormality === 'invert') {
      r = 255 - r;
      g = 255 - g;
      b = 255 - b;
    } else if (abnormality === 'sepia') {
      const nr = 0.393 * r + 0.769 * g + 0.189 * b;
      const ng = 0.349 * r + 0.686 * g + 0.168 * b;
      const nb = 0.272 * r + 0.534 * g + 0.131 * b;
      r = nr;
      g = ng;
      b = nb;
    } else if (abnormality === 'vivid') {
      const gray = 0.299 * r + 0.587 * g + 0.114 * b;
      r = gray + (r - gray) * 1.6;
      g = gray + (g - gray) * 1.6;
      b = gray + (b - gray) * 1.6;
    }

    d[i] = clamp(r);
    d[i + 1] = clamp(g);
    d[i + 2] = clamp(b);
  }

  ctx.putImageData(image, x, y);
}

/** 5-point star centered at (cx, cy); filled gold or hollow outline. */
function drawStar(ctx: SKRSContext2D, cx: number, cy: number, r: number, filled: boolean): void {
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
  if (filled) {
    ctx.fillStyle = '#f2c530';
    ctx.fill();
  } else {
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(242, 197, 48, 0.55)';
    ctx.stroke();
  }
}

// ---------------------------------------------------------------------------
// Default per-rarity frames. A procedural decorative border drawn over the
// finished art so each rarity is instantly recognizable. Tier (C→UR) scales
// the border weight, corner ornamentation, and glow — no image assets needed.
// ---------------------------------------------------------------------------

const RARITY_ORDER = ['c', 'r', 'sr', 'ssr', 'ur'];

function drawRarityFrame(ctx: SKRSContext2D, rarity: string, x: number, y: number, w: number, h: number): void {
  const info = rarityInfo(rarity);
  const base = info.frame;
  const tier = Math.max(0, RARITY_ORDER.indexOf(info.key)); // 0..4

  ctx.save();

  // Top-tier metals glow faintly so SSR/UR pop out of a drop row.
  if (tier >= 3) {
    ctx.shadowColor = base;
    ctx.shadowBlur = 14 + tier * 4;
  }
  // Bright outer bezel following the card's rounded edge.
  roundRect(ctx, x + 3, y + 3, w - 6, h - 6, 14);
  ctx.lineWidth = 3 + tier; // 3px common → 7px UR
  ctx.strokeStyle = lighten(base, 0.18);
  ctx.stroke();
  ctx.shadowBlur = 0;

  // Darker inner bevel line gives the border a machined, two-tone edge.
  roundRect(ctx, x + 7 + tier, y + 7 + tier, w - (7 + tier) * 2, h - (7 + tier) * 2, 11);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = darken(base, 0.4);
  ctx.stroke();

  // Corner brackets — longer and gilded as rarity climbs. UR gains a second,
  // inset bracket per corner for an ornate look.
  const inset = 6 + tier;
  const len = 16 + tier * 6;
  const bracketColor = tier >= 3 ? lighten('#f2c530', 0.1) : lighten(base, 0.35);
  drawCornerBrackets(ctx, x + inset, y + inset, w - inset * 2, h - inset * 2, len, 3 + Math.floor(tier / 2), bracketColor);
  if (tier >= 4) {
    drawCornerBrackets(ctx, x + inset + 6, y + inset + 6, w - (inset + 6) * 2, h - (inset + 6) * 2, len - 6, 2, lighten(base, 0.4));
  }

  ctx.restore();
}

/** Draw L-shaped brackets hugging each corner of the given rect. */
function drawCornerBrackets(
  ctx: SKRSContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  len: number,
  lineWidth: number,
  color: string,
): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';
  const corners: [number, number, number, number][] = [
    [x, y, 1, 1], // top-left
    [x + w, y, -1, 1], // top-right
    [x, y + h, 1, -1], // bottom-left
    [x + w, y + h, -1, -1], // bottom-right
  ];
  for (const [cx, cy, sx, sy] of corners) {
    ctx.beginPath();
    ctx.moveTo(cx, cy + sy * len);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx + sx * len, cy);
    ctx.stroke();
  }
}

// ---------------------------------------------------------------------------
// Dye border painting — each dye's stored {color, pattern} drives a unique look.
// ---------------------------------------------------------------------------

function hexToRgb(hex: string): [number, number, number] {
  let h = hex.replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = Number.parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function rgbToHex(r: number, g: number, b: number): string {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}
function mix(hex: string, target: string, t: number): string {
  const [r1, g1, b1] = hexToRgb(hex);
  const [r2, g2, b2] = hexToRgb(target);
  return rgbToHex(r1 + (r2 - r1) * t, g1 + (g2 - g1) * t, b1 + (b2 - b1) * t);
}
export const lighten = (hex: string, t: number) => mix(hex, '#ffffff', t);
export const darken = (hex: string, t: number) => mix(hex, '#000000', t);

function rgbHue(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => v / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d === 0) return 0;
  let hue: number;
  if (max === r) hue = ((g - b) / d) % 6;
  else if (max === g) hue = (b - r) / d + 2;
  else hue = (r - g) / d + 4;
  return (hue * 60 + 360) % 360;
}
function hslHex(h: number, s: number, l: number): string {
  const a = (s * Math.min(l, 1 - l)) / 100;
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const c = l / 100 - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
    return Math.round(255 * c);
  };
  return rgbToHex(f(0), f(8), f(4));
}
const hueShift = (hex: string, deg: number) => hslHex((rgbHue(hex) + deg + 360) % 360, 70, 50);

export function paintDye(ctx: SKRSContext2D, dye: RenderableDye, x: number, y: number, w: number, h: number): void {
  const c = dye.color;
  const rand = mulberry32(hashString(c + dye.pattern));
  const fillAll = (style: string | ReturnType<typeof ctx.createLinearGradient>) => {
    ctx.fillStyle = style;
    ctx.fillRect(x, y, w, h);
  };

  switch (dye.pattern) {
    case 'gradient': {
      const g = ctx.createLinearGradient(x, y, x + w, y + h);
      g.addColorStop(0, lighten(c, 0.25));
      g.addColorStop(1, darken(c, 0.3));
      fillAll(g);
      break;
    }
    case 'glow': {
      fillAll(darken(c, 0.45));
      const g = ctx.createRadialGradient(x + w / 2, y + h / 2, 8, x + w / 2, y + h / 2, Math.max(w, h) * 0.7);
      g.addColorStop(0, lighten(c, 0.35));
      g.addColorStop(1, darken(c, 0.5));
      fillAll(g);
      break;
    }
    case 'dual': {
      fillAll(c);
      ctx.fillStyle = hueShift(c, 45);
      ctx.beginPath();
      ctx.moveTo(x, y + h);
      ctx.lineTo(x + w, y);
      ctx.lineTo(x + w, y + h);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'stripes': {
      fillAll(c);
      ctx.strokeStyle = darken(c, 0.35);
      ctx.lineWidth = 10;
      for (let i = -h; i < w; i += 26) {
        ctx.beginPath();
        ctx.moveTo(x + i, y + h);
        ctx.lineTo(x + i + h, y);
        ctx.stroke();
      }
      break;
    }
    case 'speckle': {
      fillAll(c);
      for (let i = 0; i < 80; i++) {
        ctx.beginPath();
        ctx.arc(x + rand() * w, y + rand() * h, 2 + rand() * 5, 0, Math.PI * 2);
        ctx.fillStyle = rand() < 0.5 ? lighten(c, 0.4) : darken(c, 0.4);
        ctx.fill();
      }
      break;
    }
    case 'mystic': {
      // Holographic rainbow sweep + shimmer — the rare, unmistakable look.
      const base = rgbHue(c);
      const g = ctx.createLinearGradient(x, y, x + w, y + h);
      for (let i = 0; i <= 6; i++) g.addColorStop(i / 6, hslHex((base + i * 60) % 360, 90, 60));
      fillAll(g);
      ctx.globalCompositeOperation = 'overlay';
      for (let i = 0; i < 6; i++) {
        ctx.strokeStyle = 'rgba(255,255,255,0.28)';
        ctx.lineWidth = 3 + rand() * 7;
        const sx = x + rand() * w;
        ctx.beginPath();
        ctx.moveTo(sx, y);
        ctx.lineTo(sx - h * 0.5, y + h);
        ctx.stroke();
      }
      ctx.globalCompositeOperation = 'source-over';
      break;
    }
    case 'solid':
    default:
      fillAll(c);
  }
}

export function roundRect(ctx: SKRSContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Render a single card as a PNG buffer. */
export async function renderCard(card: RenderableCard): Promise<Buffer> {
  const canvas = createCanvas(CARD_WIDTH + GAP * 2, CARD_HEIGHT + GAP * 2);
  const ctx = canvas.getContext('2d');
  await drawCard(ctx, card, GAP, GAP);
  return canvas.encode('png');
}

/** Render a row of cards (a drop) as a PNG buffer. */
export async function renderDropRow(cards: RenderableCard[]): Promise<Buffer> {
  const width = cards.length * CARD_WIDTH + (cards.length + 1) * GAP;
  const height = CARD_HEIGHT + GAP * 2;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  for (let i = 0; i < cards.length; i++) {
    await drawCard(ctx, cards[i], GAP + i * (CARD_WIDTH + GAP), GAP);
  }
  return canvas.encode('png');
}
