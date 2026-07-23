import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { repairCard } from '../lib/repair';
import { durabilityBar } from '../lib/stats';
import type { Command } from './types';

export const repair: Command = {
  data: new SlashCommandBuilder()
    .setName('repair')
    .setDescription('Restore a card to full durability')
    .addStringOption((opt) =>
      opt.setName('code').setDescription('The card code, e.g. K7M2XA').setRequired(true),
    ),
  async execute(interaction) {
    const result = await repairCard(interaction.user.id, interaction.options.getString('code', true));
    if (!result.ok) {
      await interaction.reply({ content: result.message, flags: MessageFlags.Ephemeral });
      return;
    }
    await interaction.reply(`${result.message}\nDurability: ${durabilityBar(100)}`);
  },
};
