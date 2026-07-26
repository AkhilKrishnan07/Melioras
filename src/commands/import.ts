import {
  AttachmentBuilder,
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { isBotAdmin } from '../config';
import { importCharacter } from '../lib/characterImport';
import { prisma } from '../lib/db';
import { renderCard } from '../lib/render';
import { RARITIES, rarityInfo } from '../lib/rarity';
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

    const character = interaction.options.getString('character', true);
    const series = interaction.options.getString('series', true);
    const rarity = interaction.options.getString('rarity') ?? 'r';
    const slug = interaction.options.getString('slug') ?? undefined;

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      const result = await importCharacter({ character, series, rarity, slug });

      // Make the definition live immediately so it can start dropping — same
      // upsert prisma/seed.ts does, just for this one character.
      const def = await prisma.cardDefinition.upsert({
        where: { slug: result.seed.slug },
        update: { name: result.seed.name, series: result.seed.series, rarity: result.seed.rarity },
        create: result.seed,
      });

      const png = await renderCard({
        slug: result.seed.slug,
        name: result.seed.name,
        series: result.seed.series,
        rarity: result.seed.rarity,
        printNumber: def.totalPrints || 1,
        condition: 'mint',
      });
      const attachment = new AttachmentBuilder(png, { name: 'card.png' });
      const info = rarityInfo(result.seed.rarity);

      const embed = new EmbedBuilder()
        .setTitle(`${info.emoji} ${result.isNewCharacter ? 'Imported' : 'Updated'}: ${result.seed.name}`)
        .setDescription(
          `**${result.seed.series}** · ${info.label}` +
            (result.nativeName ? `\n${result.nativeName}` : '') +
            (result.description ? `\n\n${result.description.split('\n')[0].slice(0, 300)}` : ''),
        )
        .addFields(
          { name: 'Slug', value: `\`${result.seed.slug}\``, inline: true },
          { name: 'Rarity', value: info.short, inline: true },
          { name: 'AniList', value: `[#${result.anilistId}](https://anilist.co/character/${result.anilistId})`, inline: true },
        )
        .setColor(info.color)
        .setImage('attachment://card.png')
        .setFooter({ text: 'Now live in the card pool — it can drop and be pulled.' });

      await interaction.editReply({ embeds: [embed], files: [attachment] });
    } catch (err) {
      await interaction.editReply({ content: `✗ Import failed: ${err instanceof Error ? err.message : String(err)}` });
    }
  },
};
