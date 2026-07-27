import { InteractionContextType, MessageFlags, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { isBotAdmin } from '../config';
import { startImport } from '../lib/importFlow';
import { RARITIES } from '../lib/rarity';
import type { Command } from './types';

export const importCmd: Command = {
  data: new SlashCommandBuilder()
    .setName('import')
    .setDescription('Import a real anime/manga/manhwa/manhua character as a card (bot admins only)')
    .setContexts(InteractionContextType.Guild, InteractionContextType.BotDM)
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addStringOption((opt) => opt.setName('character').setDescription('Character name, e.g. "Levi Ackerman"').setRequired(true))
    .addStringOption((opt) => opt.setName('series').setDescription('Series name, e.g. "Attack on Titan"').setRequired(true))
    .addStringOption((opt) =>
      opt
        .setName('rarity')
        .setDescription('Card rarity (default: Rare)')
        .addChoices(...Object.values(RARITIES).map((r) => ({ name: r.label, value: r.key }))),
    )
    .addStringOption((opt) => opt.setName('slug').setDescription('Override the auto-generated slug (optional)')),
  async execute(interaction) {
    // Minting real cards into the global pool is a bot-owner action.
    if (!isBotAdmin(interaction.user.id)) {
      await interaction.reply({ content: '🔒 /import is restricted to bot admins.', flags: MessageFlags.Ephemeral });
      return;
    }

    // Opens a preview with a scrollable portrait gallery + confirm buttons —
    // nothing is added until the admin clicks ✅ Add. See lib/importFlow.ts.
    await startImport(interaction, {
      character: interaction.options.getString('character', true),
      series: interaction.options.getString('series', true),
      rarity: interaction.options.getString('rarity') ?? 'r',
      slug: interaction.options.getString('slug') ?? undefined,
    });
  },
};
