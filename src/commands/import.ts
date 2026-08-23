import { InteractionContextType, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { isBotAdmin } from '../config';
import { startImport } from '../lib/importFlow';
import { IMPORT_SOURCES, ImportSourceKey } from '../lib/importSources';
import { RARITIES } from '../lib/rarity';
import type { Command } from './types';

export const importCmd: Command = {
  data: new SlashCommandBuilder()
    .setName('import')
    .setDescription('Import a character from any work of fiction as a card (bot admins only)')
    .setContexts(InteractionContextType.Guild, InteractionContextType.BotDM)
    .addStringOption((opt) => opt.setName('character').setDescription('Character name, e.g. "Levi Ackerman"').setRequired(true))
    .addStringOption((opt) => opt.setName('series').setDescription('Series name, e.g. "Attack on Titan"').setRequired(true))
    .addStringOption((opt) =>
      opt
        .setName('rarity')
        .setDescription('Card rarity (default: Rare)')
        .addChoices(...Object.values(RARITIES).map((r) => ({ name: r.label, value: r.key }))),
    )
    .addStringOption((opt) =>
      opt
        .setName('source')
        .setDescription('Where to search (default: Anime & Manga)')
        .addChoices(...IMPORT_SOURCES.map((s) => ({ name: s.label, value: s.key }))),
    )
    .addStringOption((opt) => opt.setName('slug').setDescription('Override the auto-generated slug (optional)'))
    .addAttachmentOption((opt) => opt.setName('image').setDescription('Upload your own portrait — added as the first gallery option (optional)')),
  async execute(interaction) {
    // Minting real cards into the global pool is a bot-owner action.
    if (!isBotAdmin(interaction.user.id)) {
      await interaction.reply({ content: '🔒 /import is restricted to bot admins.', flags: MessageFlags.Ephemeral });
      return;
    }

    // Opens a preview with a scrollable portrait gallery + confirm buttons —
    // nothing is added until the admin clicks ✅ Add. See lib/importFlow.ts.
    const image = interaction.options.getAttachment('image');
    if (image && !(image.contentType ?? '').startsWith('image/')) {
      await interaction.reply({ content: '🖼️ The attached file must be an image.', flags: MessageFlags.Ephemeral });
      return;
    }
    await startImport(interaction, {
      character: interaction.options.getString('character', true),
      series: interaction.options.getString('series', true),
      rarity: interaction.options.getString('rarity') ?? 'r',
      slug: interaction.options.getString('slug') ?? undefined,
      uploadUrl: image?.url,
      source: (interaction.options.getString('source') as ImportSourceKey | null) ?? undefined,
    });
  },
};
