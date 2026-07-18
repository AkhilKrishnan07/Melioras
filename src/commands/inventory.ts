import { SlashCommandBuilder } from 'discord.js';
import { buildInventoryPage } from '../lib/inventoryView';
import type { Command } from './types';

export const inventory: Command = {
  data: new SlashCommandBuilder()
    .setName('inventory')
    .setDescription('Your currencies, cards, and frames in one place')
    .addUserOption((opt) => opt.setName('user').setDescription('Whose inventory (defaults to you)')),
  async execute(interaction) {
    const target = interaction.options.getUser('user') ?? interaction.user;
    await interaction.reply(await buildInventoryPage(target.id, target.username));
  },
};
