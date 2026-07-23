import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { upgradeCard } from '../lib/upgrade';
import type { Command } from './types';

export const upgrade: Command = {
  data: new SlashCommandBuilder()
    .setName('upgrade')
    .setDescription("Improve a card's condition by one tier (boosts its Purity stat)")
    .addStringOption((opt) =>
      opt.setName('code').setDescription('The card code, e.g. K7M2XA').setRequired(true),
    ),
  async execute(interaction) {
    const reply = await upgradeCard(interaction.user.id, interaction.options.getString('code', true));
    await interaction.reply({ content: reply.message, flags: reply.ok ? undefined : MessageFlags.Ephemeral });
  },
};
