// Karuta-style dye generation. Buying a dye rolls a brand-new, unique one:
// a random color, a random pattern, and a rare "mystic" chance. No two dyes
// are alike. The generated properties are stored on the Dye row; the renderer
// (lib/render.ts) paints the card border from them.
import { GAME } from './constants';

export type DyePattern = 'solid' | 'gradient' | 'stripes' | 'speckle' | 'glow' | 'dual' | 'mystic';

const NORMAL_PATTERNS: DyePattern[] = ['solid', 'gradient', 'stripes', 'speckle', 'glow', 'dual'];

/** Every pattern including the rare `mystic` — the one source of truth for
 *  filter UIs, the customId encoding, and the web catalog. Add a pattern here
 *  and downstream lists derive it instead of re-listing (and silently missing it). */
export const ALL_DYE_PATTERNS: DyePattern[] = [...NORMAL_PATTERNS, 'mystic'];

// Whimsical name parts so each dye gets a flavorful, human-ish label.
const ADJECTIVES = [
  'Faded', 'Radiant', 'Deep', 'Pale', 'Burning', 'Frosted', 'Velvet', 'Wild', 'Silent', 'Molten',
  'Dusky', 'Lucid', 'Gilded', 'Storm', 'Neon', 'Ancient', 'Twilight', 'Crystal', 'Shadow', 'Dawn',
];
const NOUNS = [
  'Ember', 'Tide', 'Bloom', 'Veil', 'Mirage', 'Comet', 'Fern', 'Quartz', 'Whisper', 'Aurora',
  'Cinder', 'Drift', 'Halo', 'Pulse', 'Lotus', 'Rift', 'Glimmer', 'Thorn', 'Wisp', 'Nova',
];

function pick<T>(arr: T[], rand: () => number): T {
  return arr[Math.floor(rand() * arr.length)];
}

export interface GeneratedDye {
  color: string; // primary hex color
  pattern: DyePattern;
  mystic: boolean;
  name: string;
}

function hslToHex(h: number, s: number, l: number): string {
  const s01 = s / 100;
  const l01 = l / 100;
  const a = s01 * Math.min(l01, 1 - l01);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const c = l01 - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
    return Math.round(255 * c)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

/**
 * Roll a fresh, unique dye. 1-in-`mysticDyeChance` chance of a mystic dye.
 * Pass a seeded PRNG (e.g. mulberry32) to make the roll deterministic —
 * the simulator regenerates whole pull batches from a stored seed.
 */
export function generateDye(rand: () => number = Math.random): GeneratedDye {
  const mystic = rand() < GAME.mysticDyeChance;
  const hue = Math.floor(rand() * 360);
  // Mystic dyes lean vivid; normal dyes span a wide, natural range.
  const sat = mystic ? 85 + Math.floor(rand() * 15) : 45 + Math.floor(rand() * 50);
  const light = mystic ? 55 + Math.floor(rand() * 15) : 35 + Math.floor(rand() * 40);
  const color = hslToHex(hue, sat, light);
  const pattern: DyePattern = mystic ? 'mystic' : pick(NORMAL_PATTERNS, rand);
  const name = `${pick(ADJECTIVES, rand)} ${pick(NOUNS, rand)}${mystic ? ' ✦' : ''}`;
  return { color, pattern, mystic, name };
}

/** Short display label for an applied/owned dye. */
export function dyeLabel(dye: { name?: string | null; color: string; pattern: string; mystic: boolean }): string {
  const base = dye.name || `${dye.pattern} ${dye.color}`;
  return dye.mystic ? `✦ ${base} (Mystic)` : base;
}
