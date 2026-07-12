// Minigame registry + card→game resolution.
//
// Which game a card trains with is data, not code: data/training.json has a
// default game id plus override rules matched against the card's definition
// (slug / series / rarity, first match wins). Event cards get their own
// minigame by adding an override — no code changes.
import * as fs from 'fs';
import * as path from 'path';
import { GAME } from '../constants';
import { prisma } from '../db';
import type { Minigame } from './types';

const byId = new Map<string, Minigame>();
const byCode = new Map<string, Minigame>();

export function registerMinigame(game: Minigame): void {
  if (byCode.has(game.code)) throw new Error(`Minigame code '${game.code}' already registered`);
  byId.set(game.id, game);
  byCode.set(game.code, game);
}

interface TrainingConfig {
  default: string;
  overrides: { match: { slug?: string; series?: string; rarity?: string }; game: string }[];
}

let config: TrainingConfig | null = null;

function trainingConfig(): TrainingConfig {
  if (!config) {
    config = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), 'data', 'training.json'), 'utf-8'),
    ) as TrainingConfig;
  }
  return config;
}

export function resolveMinigame(definition: { slug: string; series: string; rarity: string }): Minigame {
  const cfg = trainingConfig();
  for (const override of cfg.overrides) {
    const m = override.match;
    if (m.slug && m.slug !== definition.slug) continue;
    if (m.series && m.series !== definition.series) continue;
    if (m.rarity && m.rarity !== definition.rarity) continue;
    const game = byId.get(override.game);
    if (game) return game;
  }
  const fallback = byId.get(cfg.default) ?? byId.values().next().value;
  if (!fallback) throw new Error('No minigames registered');
  return fallback;
}

export function minigameByCode(code: string): Minigame | undefined {
  return byCode.get(code);
}

/** Training gets more expensive as the card levels: base × current level. */
export function trainingCost(level: number): number {
  return GAME.trainBaseCostDust * level;
}

/**
 * Award the level. Conditional on owner AND the level the game started at, so
 * stale game messages, traded cards, and double-finishes all fail safely.
 */
export async function applyLevelUp(code: string, ownerId: string, fromLevel: number): Promise<boolean> {
  const updated = await prisma.card.updateMany({
    where: { code, ownerId, level: fromLevel },
    data: { level: { increment: 1 } },
  });
  return updated.count > 0;
}
