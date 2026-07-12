// Minigame registration + button routing. New games: implement Minigame
// (see types.ts), register here, reference in data/training.json.
import { ButtonInteraction, MessageFlags } from 'discord.js';
import { reflexGame } from './reflex';
import { minigameByCode, registerMinigame } from './registry';
import { sequenceGame } from './sequence';

registerMinigame(sequenceGame);
registerMinigame(reflexGame);

export { applyLevelUp, resolveMinigame, trainingCost } from './registry';
export type { Minigame, TrainingCard } from './types';

/** Routes tg:<gameCode>:… button clicks to the owning game. */
export async function handleTrainingButton(interaction: ButtonInteraction, parts: string[]): Promise<void> {
  const [gameCode, ...rest] = parts;
  const game = minigameByCode(gameCode);
  if (!game) {
    await interaction.reply({ content: 'This training session is from a retired minigame.', flags: MessageFlags.Ephemeral });
    return;
  }
  await game.onButton(interaction, rest);
}
