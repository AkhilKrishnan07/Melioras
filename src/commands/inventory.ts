import { EmbedBuilder, SlashCommandBuilder } from 'discord.js';
import { GAME } from '../lib/constants';
import { bannerInfo, frameInfo } from '../lib/cosmetics';
import { ensureUser, prisma } from '../lib/db';
import { appEmoji } from '../lib/emojis';
import { pullAgainRow } from '../lib/gacha';
import type { Command } from './types';

export const inventory: Command = {
  data: new SlashCommandBuilder()
    .setName('inventory')
    .setDescription('Your currencies, cards, and frames in one place')
    .addUserOption((opt) =>
      opt.setName('user').setDescription("Whose inventory (defaults to you)"),
    ),
  async execute(interaction) {
    const target = interaction.options.getUser('user') ?? interaction.user;
    const user = await ensureUser(target.id);
    const [cardCount, frames, banners] = await Promise.all([
      prisma.card.count({ where: { ownerId: target.id } }),
      prisma.userFrame.findMany({
        where: { userId: target.id },
        include: { card: { include: { definition: true } } },
        orderBy: { createdAt: 'asc' },
      }),
      prisma.userBanner.findMany({ where: { userId: target.id }, orderBy: { createdAt: 'asc' } }),
    ]);

    const frameLines = frames.map((item) => {
      const def = frameInfo(item.frameSlug);
      const name = `${def?.name ?? item.frameSlug}${def?.premium ? ' ⭐' : ''}`;
      return item.card
        ? `🖼️ **${name}** — on **${item.card.definition.name}** \`${item.card.code}\``
        : `🖼️ **${name}** — *in inventory*`;
    });

    const embed = new EmbedBuilder()
      .setTitle(`🎒 ${target.username}'s Inventory`)
      .setThumbnail(target.displayAvatarURL())
      .setColor(0x5865f2)
      .addFields(
        { name: GAME.ticketName, value: `${appEmoji('ticket')} ${user.tickets.toLocaleString()}`, inline: true },
        { name: GAME.dustName, value: `${appEmoji('stardust')} ${user.balance.toLocaleString()}`, inline: true },
        { name: GAME.gemName, value: `${appEmoji('gem')} ${user.gems.toLocaleString()}`, inline: true },
        { name: 'Cards', value: `🎴 ${cardCount.toLocaleString()} — see /collection`, inline: false },
        {
          name: `Frames (${frames.length})`,
          value: frameLines.length > 0 ? frameLines.join('\n') : '*None yet — browse /shop frames!*',
          inline: false,
        },
        {
          name: `Banners (${banners.length})`,
          value:
            banners.length > 0
              ? banners
                  .map((b) => {
                    const def = bannerInfo(b.bannerSlug);
                    const equipped = user.bannerSlug === b.bannerSlug ? ' ✅ *equipped*' : '';
                    return `🏞️ **${def?.name ?? b.bannerSlug}**${equipped}`;
                  })
                  .join('\n')
              : '*None yet — browse /shop banners!*',
          inline: false,
        },
      );

    await interaction.reply({ embeds: [embed], components: [pullAgainRow()] });
  },
};
