import type { Prisma } from '@prisma/client';
import type { ButtonInteraction, ChatInputCommandInteraction } from 'discord.js';

export type TrainingCard = Prisma.CardGetPayload<{ include: { definition: true } }>;

/**
 * A training minigame. To add a new one:
 *
 *   1. Create src/lib/minigames/<name>.ts implementing this interface.
 *   2. Register it in src/lib/minigames/index.ts.
 *   3. Point cards at it in data/training.json (by slug, series, or rarity) —
 *      or make it the default. No other code changes.
 *
 * Games own their whole lifecycle: `start` sends the opening message as the
 * reply to /train (payment has already happened), and `onButton` receives
 * every `tg:<code>:…` button click. Keep all game state in customIds so games
 * survive restarts and work on any shard. Difficulty should scale with the
 * card's current level — that's the contract that keeps leveling fair.
 */
export interface Minigame {
  /** Stable id referenced by data/training.json, e.g. "sequence". */
  id: string;
  /** One-character customId namespace piece — must be unique across games. */
  code: string;
  name: string;
  description: string;
  start(interaction: ChatInputCommandInteraction, card: TrainingCard, level: number, cost: number): Promise<void>;
  onButton(interaction: ButtonInteraction, parts: string[]): Promise<void>;
}
