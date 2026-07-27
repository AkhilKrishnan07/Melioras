import { SlashCommandBuilder } from 'discord.js';
import { GAME } from '../lib/constants';
import { runWish } from '../lib/gacha';
import type { Command } from './types';

export const pull: Command = {
  data: new SlashCommandBuilder()
    .setName('pull')
    .setDescription(
      `Wish (${GAME.pullCostTickets} ${GAME.pullCostTickets === 1 ? 'Ticket' : GAME.ticketName}): roll ${GAME.wishChoices} cards and pick one — pick fast for higher Swiftness!`,
    ),
  async execute(interaction) {
    await interaction.deferReply();
    const result = await runWish(interaction.user.id);
    if (!result.ok) {
      await interaction.editReply(result.message);
      return;
    }
    await interaction.editReply({ embeds: result.embeds, files: result.files, components: result.components });
  },
};
