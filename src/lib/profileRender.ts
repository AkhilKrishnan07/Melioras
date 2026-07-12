// Mazoku-style profile cards: banner background, avatar, stats, and the
// player's showcase card rendered at the side.
import { createCanvas, loadImage, SKRSContext2D } from '@napi-rs/canvas';
import * as fs from 'fs';
import * as path from 'path';
import { bannerInfo } from './cosmetics';
import { renderCard, RenderableCard } from './render';

const WIDTH = 840;
const HEIGHT = 360;

function font(sizePx: number, weight = 'bold'): string {
  return `${weight} ${sizePx}px Arial, "DejaVu Sans", sans-serif`;
}

function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export interface ProfileData {
  userId: string;
  username: string;
  avatarUrl: string;
  bannerSlug: string | null;
  tickets: number;
  dust: number;
  gems: number;
  cardCount: number;
  clanName: string | null;
  showcase: RenderableCard | null; // the player's best card
}

export async function renderProfile(profile: ProfileData): Promise<Buffer> {
  const canvas = createCanvas(WIDTH, HEIGHT);
  const ctx = canvas.getContext('2d');

  // --- Banner background: PNG override → gradient from registry → procedural
  const banner = bannerInfo(profile.bannerSlug);
  const bannerFile = banner ? path.join(process.cwd(), 'assets', 'banners', `${banner.slug}.png`) : null;
  if (bannerFile && fs.existsSync(bannerFile)) {
    try {
      const img = await loadImage(bannerFile);
      const scale = Math.max(WIDTH / img.width, HEIGHT / img.height);
      ctx.drawImage(img, (WIDTH - img.width * scale) / 2, (HEIGHT - img.height * scale) / 2, img.width * scale, img.height * scale);
    } catch {
      drawGradientBanner(ctx, banner?.colors ?? null, profile.userId);
    }
  } else {
    drawGradientBanner(ctx, banner?.colors ?? null, profile.userId);
  }

  // Soft dark overlay for text legibility
  const overlay = ctx.createLinearGradient(0, 0, 0, HEIGHT);
  overlay.addColorStop(0, 'rgba(10, 10, 14, 0.15)');
  overlay.addColorStop(1, 'rgba(10, 10, 14, 0.75)');
  ctx.fillStyle = overlay;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);

  // --- Showcase card on the right
  if (profile.showcase) {
    try {
      const cardImage = await loadImage(await renderCard(profile.showcase));
      const cardHeight = 310;
      const cardWidth = (cardImage.width / cardImage.height) * cardHeight;
      ctx.drawImage(cardImage, WIDTH - cardWidth - 12, (HEIGHT - cardHeight) / 2, cardWidth, cardHeight);
    } catch {
      // showcase is decorative — never fail the profile over it
    }
  }

  // --- Avatar (circle-clipped, with fallback initial)
  const ax = 48;
  const ay = 64;
  const size = 112;
  ctx.save();
  ctx.beginPath();
  ctx.arc(ax + size / 2, ay + size / 2, size / 2, 0, Math.PI * 2);
  ctx.closePath();
  ctx.clip();
  try {
    const avatar = await loadImage(profile.avatarUrl);
    ctx.drawImage(avatar, ax, ay, size, size);
  } catch {
    ctx.fillStyle = `hsl(${hashString(profile.userId) % 360}, 55%, 45%)`;
    ctx.fillRect(ax, ay, size, size);
    ctx.font = font(56);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(profile.username[0]?.toUpperCase() ?? '?', ax + size / 2, ay + size / 2);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }
  ctx.restore();
  ctx.beginPath();
  ctx.arc(ax + size / 2, ay + size / 2, size / 2 + 3, 0, Math.PI * 2);
  ctx.lineWidth = 5;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
  ctx.stroke();

  // --- Text block
  const tx = ax + size + 28;
  ctx.fillStyle = '#ffffff';
  ctx.font = font(34);
  ctx.fillText(profile.username, tx, ay + 44);

  // No emoji in canvas text — system fonts render them as tofu boxes
  ctx.font = font(19, 'normal');
  ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
  ctx.fillText(profile.clanName ? `Clan: ${profile.clanName}` : 'No clan', tx, ay + 76);

  ctx.font = font(20);
  ctx.fillStyle = '#ffffff';
  ctx.fillText(
    `Tickets ${profile.tickets.toLocaleString()}   ·   Stardust ${profile.dust.toLocaleString()}   ·   Gems ${profile.gems.toLocaleString()}`,
    tx,
    ay + 116,
  );
  ctx.fillText(`Cards collected: ${profile.cardCount.toLocaleString()}`, tx, ay + 150);

  // Banner name plate
  if (banner) {
    ctx.font = font(14, 'normal');
    ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
    ctx.fillText(`Banner: ${banner.name}`, 24, HEIGHT - 18);
  }

  return canvas.encode('png');
}

function drawGradientBanner(ctx: SKRSContext2D, colors: [string, string] | null, seed: string): void {
  let from: string;
  let to: string;
  if (colors) {
    [from, to] = colors;
  } else {
    const hue = hashString(seed) % 360;
    from = `hsl(${hue}, 60%, 42%)`;
    to = `hsl(${(hue + 60) % 360}, 65%, 22%)`;
  }
  const grad = ctx.createLinearGradient(0, 0, WIDTH, HEIGHT);
  grad.addColorStop(0, from);
  grad.addColorStop(1, to);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);

  // Subtle diagonal shine
  ctx.fillStyle = 'rgba(255, 255, 255, 0.06)';
  for (let i = 0; i < 4; i++) {
    ctx.beginPath();
    ctx.moveTo(i * 260, 0);
    ctx.lineTo(i * 260 + 120, 0);
    ctx.lineTo(i * 260 - 60, HEIGHT);
    ctx.lineTo(i * 260 - 180, HEIGHT);
    ctx.closePath();
    ctx.fill();
  }
}
