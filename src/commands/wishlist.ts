import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { GAME } from '../lib/constants';
import { prisma } from '../lib/db';
import { rarityInfo } from '../lib/rarity';
import { addWish, removeWish } from '../lib/wishlistActions';
import { buildWishlistPage } from '../lib/wishlistView';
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
      await interaction.reply(await buildWishlistPage(target.id, target.username));
      return;
    }

    const slug = interaction.options.getString('character', true);
    const reply = sub === 'add' ? await addWish(userId, slug) : await removeWish(userId, slug);
    await interaction.reply({ content: reply.message, flags: MessageFlags.Ephemeral });
  },
};
