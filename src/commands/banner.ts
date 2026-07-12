import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { GAME } from '../lib/constants';
import { allBanners, bannerInfo } from '../lib/cosmetics';
import { ensureUser, prisma } from '../lib/db';
import type { Command } from './types';

class InsufficientGemsError extends Error {}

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
    await ensureUser(userId);

    if (sub === 'unequip') {
      await prisma.user.update({ where: { id: userId }, data: { bannerSlug: null } });
      await interaction.reply({ content: 'Back to the default banner.', flags: MessageFlags.Ephemeral });
      return;
    }

    const def = bannerInfo(interaction.options.getString('name', true));
    if (!def) {
      await interaction.reply({ content: 'Unknown banner — pick one from the autocomplete.', flags: MessageFlags.Ephemeral });
      return;
    }

    if (sub === 'buy') {
      const owned = await prisma.userBanner.findUnique({
        where: { userId_bannerSlug: { userId, bannerSlug: def.slug } },
      });
      if (owned) {
        await interaction.reply({ content: `You already own **${def.name}** — /banner equip it!`, flags: MessageFlags.Ephemeral });
        return;
      }
      try {
        await prisma.$transaction(async (tx) => {
          const paid = await tx.user.updateMany({
            where: { id: userId, gems: { gte: def.priceGems } },
            data: { gems: { decrement: def.priceGems } },
          });
          if (paid.count === 0) throw new InsufficientGemsError();
          await tx.userBanner.create({ data: { userId, bannerSlug: def.slug } });
          // Equip immediately — buying implies wanting it
          await tx.user.update({ where: { id: userId }, data: { bannerSlug: def.slug } });
        });
      } catch (err) {
        if (err instanceof InsufficientGemsError) {
          await interaction.reply({
            content: `**${def.name}** costs ${GAME.gemSymbol} **${def.priceGems} ${GAME.gemName}** — earn ${GAME.gemName} from /daily and war seasons.`,
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        throw err;
      }
      await interaction.reply(`🖼️ **${def.name}** bought and equipped! Show it off with /profile.`);
      return;
    }

    // equip
    const owned = await prisma.userBanner.findUnique({
      where: { userId_bannerSlug: { userId, bannerSlug: def.slug } },
    });
    if (!owned) {
      await interaction.reply({
        content: `You don't own **${def.name}** yet — buy it with /banner buy.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    await prisma.user.update({ where: { id: userId }, data: { bannerSlug: def.slug } });
    await interaction.reply(`✅ **${def.name}** equipped! Check /profile.`);
  },
};
