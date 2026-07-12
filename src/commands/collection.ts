import { SlashCommandBuilder } from 'discord.js';
import { buildCollectionPage } from '../lib/collectionView';
import type { Command } from './types';

export const collection: Command = {
  data: new SlashCommandBuilder()
    .setName('collection')
    .setDescription('Browse a card collection')
    .addUserOption((opt) =>
      opt.setName('user').setDescription('Whose collection to view (defaults to you)'),
    ),
  async execute(interaction) {
    const target = interaction.options.getUser('user') ?? interaction.user;
    const view = await buildCollectionPage(target.id, target.username, 0);
    await interaction.reply(view);
  },
};
