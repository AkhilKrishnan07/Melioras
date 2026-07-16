// Karuta-style standalone dye images. Each dye renders as its own organic
// paint-splash blob — not painted onto a card — showing the dye's pattern,
// gradient, and imperfections. The blob shape is seeded from the dye's own
// identity, so every dye has a unique silhouette that never changes between
// renders (same determinism approach as the procedural card art).
import { Canvas, createCanvas, SKRSContext2D } from '@napi-rs/canvas';
import { darken, hashString, lighten, mulberry32, paintDye } from './render';

export interface SwatchInput {
  color: string;
  pattern: string; // solid | gradient | stripes | speckle | glow | dual | mystic
  mystic: boolean;
  name?: string | null;
  id?: number; // DB id when rendering an owned dye — keeps twins visually distinct
}

export const SWATCH_SIZE = 260;

// --- shape tuning knobs (iterate here, verify with `npm run render:test`) ---
const BLOB_RADIUS = 0.34; // base blob radius as a fraction of canvas size
const BLOB_POINTS_MIN = 10;
const BLOB_POINTS_MAX = 14;
const BLOB_WOBBLE_MIN = 0.72; // per-point radius spread → silhouette roughness
const BLOB_WOBBLE_MAX = 1.05;
const DROPLETS_MIN = 2; // satellite paint droplets around the blob
const DROPLETS_MAX = 4;
const SPECK_COUNT = 12; // light/dark imperfection dots inside the blob
const HOLE_COUNT_MIN = 2; // small translucent "worn" holes
const HOLE_COUNT_MAX = 4;
const HIGHLIGHT_ALPHA = 0.22;
const RIM_ALPHA = 0.8;

interface Pt {
  x: number;
  y: number;
}

/** Closed Catmull-Rom spline through the points, as canvas bezier segments. */
function tracePath(ctx: SKRSContext2D, pts: Pt[]): void {
  const n = pts.length;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const p3 = pts[(i + 2) % n];
    ctx.bezierCurveTo(
      p1.x + (p2.x - p0.x) / 6,
      p1.y + (p2.y - p0.y) / 6,
      p2.x - (p3.x - p1.x) / 6,
      p2.y - (p3.y - p1.y) / 6,
      p2.x,
      p2.y,
    );
  }
  ctx.closePath();
}

function blobPoints(rand: () => number, cx: number, cy: number, radius: number): Pt[] {
  const n = BLOB_POINTS_MIN + Math.floor(rand() * (BLOB_POINTS_MAX - BLOB_POINTS_MIN + 1));
  const step = (Math.PI * 2) / n;
  const pts: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const angle = i * step + (rand() - 0.5) * step * 0.6;
    const r = radius * (BLOB_WOBBLE_MIN + rand() * (BLOB_WOBBLE_MAX - BLOB_WOBBLE_MIN));
    pts.push({ x: cx + Math.cos(angle) * r, y: cy + Math.sin(angle) * r });
  }
  return pts;
}

function drawSparkle(ctx: SKRSContext2D, x: number, y: number, r: number): void {
  // 4-point star cross — the mystic shimmer accent
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.quadraticCurveTo(x, y, x, y + r);
  ctx.quadraticCurveTo(x, y, x - r, y);
  ctx.quadraticCurveTo(x, y, x, y - r);
  ctx.closePath();
  ctx.fill();
}

/** Draw one swatch onto its own transparent canvas (blob + droplets, no shadow). */
function paintSwatchBody(size: number, dye: SwatchInput, rand: () => number): Canvas {
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d');
  const cx = size / 2;
  const cy = size / 2;
  const radius = size * BLOB_RADIUS;
  const pts = blobPoints(rand, cx, cy, radius);
  const renderDye = { color: dye.color, pattern: dye.pattern, mystic: dye.mystic };

  // Satellite droplets first, so the main blob overlaps them where they touch
  const droplets = DROPLETS_MIN + Math.floor(rand() * (DROPLETS_MAX - DROPLETS_MIN + 1));
  for (let i = 0; i < droplets; i++) {
    const angle = rand() * Math.PI * 2;
    const dist = radius * (1.18 + rand() * 0.32);
    const r = size * (0.02 + rand() * 0.035);
    const margin = r + size * 0.02;
    const dx = Math.min(size - margin, Math.max(margin, cx + Math.cos(angle) * dist));
    const dy = Math.min(size - margin, Math.max(margin, cy + Math.sin(angle) * dist));
    ctx.beginPath();
    ctx.arc(dx, dy, r, 0, Math.PI * 2);
    ctx.fillStyle = rand() < 0.5 ? dye.color : lighten(dye.color, 0.15);
    ctx.fill();
    ctx.lineWidth = Math.max(1, size * 0.006);
    ctx.strokeStyle = darken(dye.color, 0.35);
    ctx.stroke();
    // tiny gloss dot
    ctx.beginPath();
    ctx.arc(dx - r * 0.3, dy - r * 0.3, r * 0.28, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.fill();
  }

  // Main blob: clip to the splash silhouette, fill with the dye's own pattern
  ctx.save();
  tracePath(ctx, pts);
  ctx.clip();
  paintDye(ctx, renderDye, 0, 0, size, size);

  // Imperfections: seeded light/dark specks
  for (let i = 0; i < SPECK_COUNT; i++) {
    const angle = rand() * Math.PI * 2;
    const dist = rand() * radius * 0.9;
    ctx.beginPath();
    ctx.arc(cx + Math.cos(angle) * dist, cy + Math.sin(angle) * dist, size * (0.005 + rand() * 0.012), 0, Math.PI * 2);
    ctx.fillStyle = rand() < 0.5 ? 'rgba(255,255,255,0.16)' : 'rgba(0,0,0,0.16)';
    ctx.fill();
  }

  // Glossy top-left highlight
  const hg = ctx.createRadialGradient(cx - radius * 0.38, cy - radius * 0.42, size * 0.01, cx - radius * 0.38, cy - radius * 0.42, radius * 0.95);
  hg.addColorStop(0, `rgba(255,255,255,${HIGHLIGHT_ALPHA})`);
  hg.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = hg;
  ctx.fillRect(0, 0, size, size);

  // Mystic dyes get shimmer sparkles on top of the holographic sweep
  if (dye.mystic) {
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    for (let i = 0; i < 5; i++) {
      const angle = rand() * Math.PI * 2;
      const dist = rand() * radius * 0.8;
      drawSparkle(ctx, cx + Math.cos(angle) * dist, cy + Math.sin(angle) * dist, size * (0.015 + rand() * 0.02));
    }
  }
  ctx.restore();

  // Worn "holes" — punched through the blob (and anything beneath it on this layer)
  const holes = HOLE_COUNT_MIN + Math.floor(rand() * (HOLE_COUNT_MAX - HOLE_COUNT_MIN + 1));
  ctx.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < holes; i++) {
    const angle = rand() * Math.PI * 2;
    const dist = radius * (0.45 + rand() * 0.35);
    ctx.beginPath();
    ctx.arc(cx + Math.cos(angle) * dist, cy + Math.sin(angle) * dist, size * (0.008 + rand() * 0.012), 0, Math.PI * 2);
    ctx.globalAlpha = 0.55 + rand() * 0.35;
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';

  // Rim stroke re-traces the silhouette so the splash reads as one solid object
  tracePath(ctx, pts);
  ctx.lineWidth = Math.max(1.5, size * 0.012);
  ctx.globalAlpha = RIM_ALPHA;
  ctx.strokeStyle = dye.mystic ? 'rgba(255,255,255,0.75)' : darken(dye.color, 0.35);
  ctx.stroke();
  ctx.globalAlpha = 1;

  return canvas;
}

function swatchSeed(dye: SwatchInput): number {
  return hashString(`${dye.id ?? ''}|${dye.color}|${dye.pattern}|${dye.name ?? ''}`);
}

function drawSwatch(ctx: SKRSContext2D, dye: SwatchInput, x: number, y: number, size: number): void {
  const body = paintSwatchBody(size, dye, mulberry32(swatchSeed(dye)));
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.35)';
  ctx.shadowBlur = size * 0.05;
  ctx.shadowOffsetY = size * 0.025;
  ctx.drawImage(body, x, y);
  ctx.restore();
}

/** Render a single dye as its own transparent-background PNG. */
export async function renderDyeSwatch(dye: SwatchInput, size = SWATCH_SIZE): Promise<Buffer> {
  const canvas = createCanvas(size, size);
  drawSwatch(canvas.getContext('2d'), dye, 0, 0, size);
  return canvas.encode('png');
}

/** Render a grid of dye swatches (inventory pages, simulator browsing). */
export async function renderDyeSwatchGrid(dyes: SwatchInput[], cols = 5, cell = 150): Promise<Buffer> {
  const count = Math.max(1, dyes.length);
  const columns = Math.min(cols, count);
  const rows = Math.ceil(count / columns);
  const pad = Math.round(cell * 0.06);
  const canvas = createCanvas(columns * (cell + pad) + pad, rows * (cell + pad) + pad);
  const ctx = canvas.getContext('2d');
  for (let i = 0; i < dyes.length; i++) {
    const gx = pad + (i % columns) * (cell + pad);
    const gy = pad + Math.floor(i / columns) * (cell + pad);
    drawSwatch(ctx, dyes[i], gx, gy, cell);
  }
  return canvas.encode('png');
}
