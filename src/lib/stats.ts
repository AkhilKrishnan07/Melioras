// Karuta-style graded stat system. Every card's combat stats derive from four
// modifiers, each graded S/A/B/C/F:
//
//   Vanity    — version number (low versions are strongest, like Karuta prints)
//   Purity    — condition rolled at claim (mint = S … damaged = F)
//   Swiftness — how fast the drop was grabbed (gacha pulls get a neutral B)
//   Wellness  — S when healthy, F when injured (durability 0), like Karuta
//   Style     — cosmetics, like Karuta: dye = C, frame = B, frame+dye = A,
//               premium frame+dye = S. Adds a flat power bonus.
//
// Stats are computed on the fly from stored facts (version, condition, claim
// time, durability, cosmetics), so the balance formula can be tuned any time
// without a data migration.
import type { Condition } from './condition';
import { GAME } from './constants';
import { frameInfo } from './cosmetics';
import { rarityInfo } from './rarity';

export type Grade = 'S' | 'A' | 'B' | 'C' | 'F';

const GRADE_VALUE: Record<Grade, number> = { S: 1.0, A: 0.85, B: 0.7, C: 0.55, F: 0.35 };

/** Version tiers mirror Karuta's print tiers: 1–9 SP, 10–99 LP, 100–999 MP, 1000+ HP. */
export function vanityGrade(version: number): Grade {
  if (version <= 9) return 'S';
  if (version <= 99) return 'A';
  if (version <= 499) return 'B';
  if (version <= 999) return 'C';
  return 'F';
}

const PURITY_BY_CONDITION: Record<Condition, Grade> = {
  mint: 'S',
  excellent: 'A',
  good: 'B',
  poor: 'C',
  damaged: 'F',
};

export function purityGrade(condition: string): Grade {
  return PURITY_BY_CONDITION[condition as Condition] ?? 'B';
}

export function swiftnessGrade(claimMs: number | null): Grade {
  if (claimMs === null) return 'B'; // no timing recorded (e.g. admin gift): neutral
  if (claimMs < 500) return 'S'; // lightning reflexes — under half a second
  if (claimMs < 2_000) return 'A';
  if (claimMs < 5_000) return 'B';
  if (claimMs < 15_000) return 'C';
  return 'F';
}

export function styleGrade(frameSlug?: string | null, hasDye = false): Grade {
  const frame = frameInfo(frameSlug);
  if (frame?.premium && hasDye) return 'S';
  if (frame && hasDye) return 'A';
  if (frame) return 'B';
  if (hasDye) return 'C';
  return 'F';
}

// Style is a flat bonus rather than part of the multiplier, so undecorated
// cards keep exactly their pre-cosmetics stats.
const STYLE_BONUS: Record<Grade, number> = { S: 15, A: 10, B: 6, C: 3, F: 0 };

export interface StatCard {
  code: string;
  printNumber: number;
  condition: string;
  claimMs: number | null;
  durability: number;
  level?: number; // /train levels; defaults to 1
  hasDye?: boolean; // whether an applied dye is present (feeds Style grade)
  frameSlug?: string | null;
  definition: { rarity: string };
}

export interface CardStats {
  vanity: Grade;
  purity: Grade;
  swiftness: Grade;
  wellness: Grade; // S or F, Karuta-style
  style: Grade;
  injured: boolean;
  power: number; // headline number
  atk: number;
  hp: number;
  spd: number;
}

// Small deterministic jitter per card so two otherwise-identical cards aren't
// stat clones. Derived from the card code, so it never changes.
function jitter(code: string, salt: number): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < code.length; i++) {
    h ^= code.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return 0.95 + ((h >>> 0) % 1000) / 10000; // 0.95 – 1.05
}

export function computeStats(card: StatCard): CardStats {
  const vanity = vanityGrade(card.printNumber);
  const purity = purityGrade(card.condition);
  const swiftness = swiftnessGrade(card.claimMs);
  const style = styleGrade(card.frameSlug, card.hasDye ?? false);
  const injured = card.durability <= 0;
  const wellness: Grade = injured ? 'F' : 'S';

  const modifier =
    (GRADE_VALUE[vanity] + GRADE_VALUE[purity] + GRADE_VALUE[swiftness]) / 3;
  const base = rarityInfo(card.definition.rarity).basePower;
  const level = card.level ?? 1;
  const power = Math.round(base * (0.5 + 0.5 * modifier)) + STYLE_BONUS[style] + (level - 1) * GAME.levelPowerBonus;

  // Worn cards fight below their potential even before they're injured.
  const wear = 0.6 + 0.4 * (Math.max(card.durability, 0) / 100);
  // Training levels make cards hit harder — ATK scales beyond the power gain.
  const levelAtk = 1 + (level - 1) * GAME.levelAtkPct;

  return {
    vanity,
    purity,
    swiftness,
    wellness,
    style,
    injured,
    power,
    atk: Math.round(power * jitter(card.code, 1) * wear * levelAtk),
    hp: Math.round(power * 4 * jitter(card.code, 2) * wear),
    spd: Math.round((40 + 60 * GRADE_VALUE[swiftness]) * jitter(card.code, 3)),
  };
}

export function formatGrades(stats: CardStats): string {
  return (
    `Vanity **${stats.vanity}** · Purity **${stats.purity}** · Swiftness **${stats.swiftness}** · ` +
    `Wellness **${stats.wellness}** · Style **${stats.style}**`
  );
}

export function durabilityBar(durability: number): string {
  const filled = Math.round(Math.max(0, Math.min(100, durability)) / 10);
  return '█'.repeat(filled) + '░'.repeat(10 - filled) + ` ${durability}%`;
}
