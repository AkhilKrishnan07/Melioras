// Frame and dye registries — the cosmetics backend.
//
// Definitions are data, not code: data/frames.json and data/dyes.json. To add
// a new frame or dye, add a JSON entry and restart. The renderer draws frames
// from their gradient colors automatically; for fully custom artwork, drop an
// overlay PNG at assets/frames/<slug>.png and it is composited over the card.
import * as fs from 'fs';
import * as path from 'path';

export interface FrameDef {
  slug: string;
  name: string;
  description: string;
  priceGems: number;
  premium?: boolean; // premium frames unlock the S Style grade (with a dye)
  colors: [string, string]; // border gradient, top → bottom
}

export interface DyeDef {
  slug: string;
  name: string;
  color: string;
  priceDust: number;
}

export interface BannerDef {
  slug: string;
  name: string;
  priceGems: number;
  colors: [string, string]; // profile banner gradient; assets/banners/<slug>.png overrides
}

function loadJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(path.join(process.cwd(), 'data', file), 'utf-8')) as T;
}

let frames: FrameDef[] | null = null;
let dyes: DyeDef[] | null = null;
let banners: BannerDef[] | null = null;

export function allFrames(): FrameDef[] {
  if (!frames) frames = loadJson<FrameDef[]>('frames.json');
  return frames;
}

export function allDyes(): DyeDef[] {
  if (!dyes) dyes = loadJson<DyeDef[]>('dyes.json');
  return dyes;
}

export function allBanners(): BannerDef[] {
  if (!banners) banners = loadJson<BannerDef[]>('banners.json');
  return banners;
}

export function bannerInfo(slug: string | null | undefined): BannerDef | null {
  if (!slug) return null;
  return allBanners().find((b) => b.slug === slug) ?? null;
}

export function frameInfo(slug: string | null | undefined): FrameDef | null {
  if (!slug) return null;
  return allFrames().find((f) => f.slug === slug) ?? null;
}

export function dyeInfo(slug: string | null | undefined): DyeDef | null {
  if (!slug) return null;
  return allDyes().find((d) => d.slug === slug) ?? null;
}
