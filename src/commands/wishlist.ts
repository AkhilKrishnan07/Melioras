import { EmbedBuilder, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { GAME } from '../lib/constants';
import { ensureUser, prisma } from '../lib/db';
import { rarityInfo } from '../lib/rarity';
import type { Command } from './types';

export const wishlist: Command = {
  data: new SlashCommandBuilder()
    .setName('wishlist')
    .setDescription(`Track up to ${GAME.wishlistMax} characters — you get pinged when they drop`)
    .addSubcommand((sub) =>
      sub
        .setName('add')
        .setDescription('Add a character to your wishlist')
        .addStringOption((opt) =>
          opt
            .setName('character')
            .setDescription('Start typing a character name…')
            .setRequired(true)
            .setAutocomplete(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('remove')
        .setDescription('Remove a character from your wishlist')
        .addStringOption((opt) =>
          opt
            .setName('character')
            .setDescription('Start typing a character name…')
            .setRequired(true)
            .setAutocomplete(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('view')
        .setDescription("View a wishlist")
        .addUserOption((opt) => opt.setName('user').setDescription('Whose wishlist (defaults to you)')),
    ),

  async autocomplete(interaction) {
    const query = interaction.options.getFocused().toLowerCase();
    const matches = await prisma.cardDefinition.findMany({
      where: query ? { name: { contains: query } } : {},
      orderBy: { name: 'asc' },
      take: 25,
    });
    await interaction.respond(
      matches.map((def) => ({
        name: `${def.name} (${def.series}) [${rarityInfo(def.rarity).short}]`,
        value: def.slug,
      })),
    );
  },

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    const userId = interaction.user.id;

    if (sub === 'view') {
      const target = interaction.options.getUser('user') ?? interaction.user;
      const entries = await prisma.wishlist.findMany({
        where: { userId: target.id },
        include: { definition: true },
        orderBy: { createdAt: 'asc' },
      });
      const embed = new EmbedBuilder()
        .setTitle(`🔔 ${target.username}'s Wishlist`)
        .setColor(0xe91e63)
        .setDescription(
          entries.length > 0
            ? entries
                .map((e) => `${rarityInfo(e.definition.rarity).emoji} **${e.definition.name}** · ${e.definition.series}`)
                .join('\n')
            : '*Nothing wishlisted yet. Use /wishlist add!*',
        )
        .setFooter({ text: `${entries.length}/${GAME.wishlistMax} slots used` });
      await interaction.reply({ embeds: [embed] });
      return;
    }

    await ensureUser(userId);
    const slug = interaction.options.getString('character', true);
    const definition = await prisma.cardDefinition.findUnique({ where: { slug } });
    if (!definition) {
      await interaction.reply({
        content: 'Unknown character — pick one from the autocomplete suggestions.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (sub === 'add') {
      const count = await prisma.wishlist.count({ where: { userId } });
      if (count >= GAME.wishlistMax) {
        await interaction.reply({
          content: `Your wishlist is full (${GAME.wishlistMax}). Remove something first.`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      await prisma.wishlist.upsert({
        where: { userId_definitionId: { userId, definitionId: definition.id } },
        update: {},
        create: { userId, definitionId: definition.id },
      });
      await interaction.reply({
        content: `🔔 **${definition.name}** added to your wishlist — you'll be pinged when they drop.`,
        flags: MessageFlags.Ephemeral,
      });
    } else {
      await prisma.wishlist.deleteMany({ where: { userId, definitionId: definition.id } });
      await interaction.reply({
        content: `**${definition.name}** removed from your wishlist.`,
        flags: MessageFlags.Ephemeral,
      });
    }
  },
};
