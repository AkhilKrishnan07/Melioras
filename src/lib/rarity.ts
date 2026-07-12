// Mazoku-style rarity ladder: C → R → SR → SSR → UR.
export type Rarity = 'c' | 'r' | 'sr' | 'ssr' | 'ur';

export interface RarityInfo {
  key: Rarity;
  label: string;
  short: string; // shown on the card frame pill
  weight: number; // relative drop/pull weight
  basePower: number; // battle stat baseline (see lib/stats.ts)
  color: number; // embed accent color
  frame: string; // card border color
  emoji: string;
}

export const RARITIES: Record<Rarity, RarityInfo> = {
  c: {
    key: 'c',
    label: 'Common',
    short: 'C',
    weight: 50,
    basePower: 60,
    color: 0x95a5a6,
    frame: '#8e9aa4',
    emoji: '⚪', // ⚪
  },
  r: {
    key: 'r',
    label: 'Rare',
    short: 'R',
    weight: 30,
    basePower: 72,
    color: 0x3498db,
    frame: '#3f9dea',
    emoji: '🔵', // 🔵
  },
  sr: {
    key: 'sr',
    label: 'Super Rare',
    short: 'SR',
    weight: 13,
    basePower: 86,
    color: 0x9b59b6,
    frame: '#a55ce8',
    emoji: '🟣', // 🟣
  },
  ssr: {
    key: 'ssr',
    label: 'Super Super Rare',
    short: 'SSR',
    weight: 5.5,
    basePower: 102,
    color: 0xf1c40f,
    frame: '#f2c530',
    emoji: '🟡', // 🟡
  },
  ur: {
    key: 'ur',
    label: 'Ultra Rare',
    short: 'UR',
    weight: 1.5,
    basePower: 120,
    color: 0xe74c3c,
    frame: '#e8425a',
    emoji: '🔴', // 🔴
  },
};

const TOTAL_WEIGHT = Object.values(RARITIES).reduce((s, r) => s + r.weight, 0);

/** Weighted random rarity roll. */
export function rollRarity(): Rarity {
  let roll = Math.random() * TOTAL_WEIGHT;
  for (const info of Object.values(RARITIES)) {
    roll -= info.weight;
    if (roll <= 0) return info.key;
  }
  return 'c';
}

/** Safe lookup that tolerates bad data in the DB. */
export function rarityInfo(rarity: string): RarityInfo {
  return RARITIES[rarity as Rarity] ?? RARITIES.c;
}
