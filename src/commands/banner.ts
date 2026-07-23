import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { GAME } from '../lib/constants';
import { allBanners } from '../lib/cosmetics';
import { buyBanner, equipBanner, unequipBanner } from '../lib/cosmeticsActions';
import { prisma } from '../lib/db';
import type { Command } from './types';

export const banner: Command = {
  data: new SlashCommandBuilder()
    .setName('banner')
    .setDescription('Buy and equip profile banners')
    .addSubcommand((sub) =>
      sub
        .setName('buy')
        .setDescription(`Buy a banner with ${GAME.gemName} (see /shop banners)`)
        .addStringOption((opt) =>
          opt.setName('name').setDescription('Which banner').setRequired(true).setAutocomplete(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('equip')
        .setDescription('Equip a banner you own')
        .addStringOption((opt) =>
          opt.setName('name').setDescription('Which banner').setRequired(true).setAutocomplete(true),
        ),
    )
    .addSubcommand((sub) => sub.setName('unequip').setDescription('Go back to the default banner')),

  async autocomplete(interaction) {
    const query = interaction.options.getFocused().toLowerCase();
    const sub = interaction.options.getSubcommand();
    let choices = allBanners();
    if (sub === 'equip') {
      const owned = await prisma.userBanner.findMany({ where: { userId: interaction.user.id } });
      const ownedSlugs = new Set(owned.map((b) => b.bannerSlug));
      choices = choices.filter((b) => ownedSlugs.has(b.slug));
    }
    await interaction.respond(
      choices
        .filter((b) => !query || b.name.toLowerCase().includes(query) || b.slug.includes(query))
        .slice(0, 25)
        .map((b) => ({ name: `${b.name} — ${b.priceGems} ${GAME.gemName}`, value: b.slug })),
    );
  },

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    const userId = interaction.user.id;

    const reply =
      sub === 'unequip'
        ? await unequipBanner(userId)
        : sub === 'buy'
          ? await buyBanner(userId, interaction.options.getString('name', true))
          : await equipBanner(userId, interaction.options.getString('name', true));

    await interaction.reply({ content: reply.message, flags: reply.ok ? undefined : MessageFlags.Ephemeral });
  },
};
