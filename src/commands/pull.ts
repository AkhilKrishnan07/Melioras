import { SlashCommandBuilder } from 'discord.js';
import { GAME } from '../lib/constants';
import { runPull } from '../lib/gacha';
import type { Command } from './types';

export const pull: Command = {
  data: new SlashCommandBuilder()
    .setName('pull')
    .setDescription(
      `Spend ${GAME.pullCostTickets} ${GAME.pullCostTickets === 1 ? 'Ticket' : GAME.ticketName} on a gacha pull`,
    ),
  async execute(interaction) {
    await interaction.deferReply();
    const result = await runPull(interaction.user.id);
    if (!result.ok) {
      await interaction.editReply(result.message);
      return;
    }
    await interaction.editReply({ embeds: result.embeds, files: result.files, components: result.components });
  },
};
