import { AttachmentBuilder, EmbedBuilder, SlashCommandBuilder } from 'discord.js';
import { ensureUser, prisma } from '../lib/db';
import { renderProfile } from '../lib/profileRender';
import { RARITIES, Rarity } from '../lib/rarity';
import type { Command } from './types';

// Showcase = highest rarity, then lowest version among those
const RARITY_RANK: Record<string, number> = Object.keys(RARITIES).reduce(
  (acc, key, index) => ({ ...acc, [key]: index }),
  {} as Record<string, number>,
);

export const profile: Command = {
  data: new SlashCommandBuilder()
    .setName('profile')
    .setDescription('Show off your profile card — banner, stats, and best card')
    .addUserOption((opt) => opt.setName('user').setDescription('Whose profile (defaults to you)')),
  async execute(interaction) {
    const target = interaction.options.getUser('user') ?? interaction.user;
    await interaction.deferReply();

    const user = await ensureUser(target.id);
    const [cardCount, cards, membership] = await Promise.all([
      prisma.card.count({ where: { ownerId: target.id } }),
      prisma.card.findMany({
        where: { ownerId: target.id },
        include: { definition: true, frame: true, dye: true },
        take: 250,
      }),
      prisma.clanMember.findUnique({ where: { userId: target.id }, include: { clan: true } }),
    ]);

    const showcase = cards.sort((a, b) => {
      const rank = (RARITY_RANK[b.definition.rarity as Rarity] ?? 0) - (RARITY_RANK[a.definition.rarity as Rarity] ?? 0);
      return rank !== 0 ? rank : a.printNumber - b.printNumber;
    })[0];

    const image = await renderProfile({
      userId: target.id,
      username: target.username,
      avatarUrl: target.displayAvatarURL({ extension: 'png', size: 256 }),
      bannerSlug: user.bannerSlug,
      tickets: user.tickets,
      dust: user.balance,
      gems: user.gems,
      cardCount,
      clanName: membership?.clan.name ?? null,
      showcase: showcase
        ? {
            ...showcase.definition,
            printNumber: showcase.printNumber,
            condition: showcase.condition,
            level: showcase.level,
            frameSlug: showcase.frame?.frameSlug ?? null,
            dye: showcase.dye,
            morph: showcase.morph,
          }
        : null,
    });

    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setImage('attachment://profile.png')
      .setFooter({ text: 'Equip banners with /banner · buy them in /shop banners' });

    await interaction.editReply({
      embeds: [embed],
      files: [new AttachmentBuilder(image, { name: 'profile.png' })],
    });
  },
};
