// Karuta-style character lookup: /lookup character:<name-or-slug> shows a
// character's rarity variants with minted/burnt/circulation counts, wishlist
// total, per-rarity render, and the owners of each version. See lib/lookupView.ts.
import { ButtonInteraction, MessageFlags, SlashCommandBuilder, StringSelectMenuInteraction } from 'discord.js';
import { buildLookup, resolveCharacter } from '../lib/lookupView';
import type { Command } from './types';

export const lookup: Command = {
  data: new SlashCommandBuilder()
    .setName('lookup')
    .setDescription('Look up a character: prints, burns, circulation, wishlists, and version owners')
    .addStringOption((opt) => opt.setName('character').setDescription('Character name or slug, e.g. "Levi Ackerman"').setRequired(true)),
  async execute(interaction) {
    const query = interaction.options.getString('character', true);
    await interaction.deferReply();
    const match = await resolveCharacter(query);
    if (!match) {
      await interaction.editReply(`No character found matching **${query}**. Try a different spelling, or use \`/import\` to add them.`);
      return;
    }
    const msg = await buildLookup(match.id, 'all', 0, match.others);
    if (!msg) {
      await interaction.editReply(`No character found matching **${query}**.`);
      return;
    }
    await interaction.editReply({ embeds: msg.embeds, files: msg.files, components: msg.components });
  },
};

/** lk button nav (lk:<id>:<filter>:<page>). */
export async function handleLookupButton(interaction: ButtonInteraction, parts: string[]): Promise<void> {
  const [id, filter, page] = parts;
  await interaction.deferUpdate();
  const msg = await buildLookup(Number.parseInt(id, 10), filter, Number.parseInt(page, 10));
  if (msg) await interaction.editReply({ embeds: msg.embeds, files: msg.files, components: msg.components, attachments: [] });
}

/** lk rarity-filter select (lk:<id>:f). */
export async function handleLookupSelect(interaction: StringSelectMenuInteraction, parts: string[]): Promise<void> {
  const [id] = parts;
  await interaction.deferUpdate();
  const msg = await buildLookup(Number.parseInt(id, 10), interaction.values[0], 0);
  if (msg) await interaction.editReply({ embeds: msg.embeds, files: msg.files, components: msg.components, attachments: [] });
}
