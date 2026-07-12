import { EmbedBuilder, SlashCommandBuilder } from 'discord.js';
import { GAME } from '../lib/constants';
import { allBanners, allDyes, allFrames } from '../lib/cosmetics';
import { appEmoji } from '../lib/emojis';
import type { Command } from './types';

export const shop: Command = {
  data: new SlashCommandBuilder()
    .setName('shop')
    .setDescription('Browse cosmetic frames and dyes')
    .addSubcommand((sub) => sub.setName('frames').setDescription(`Frames — bought with ${GAME.gemName}`))
    .addSubcommand((sub) => sub.setName('dyes').setDescription(`Dyes — bought with ${GAME.dustName}`))
    .addSubcommand((sub) => sub.setName('banners').setDescription(`Profile banners — bought with ${GAME.gemName}`)),
  async execute(interaction) {
    const sub = interaction.options.getSubcommand();

    if (sub === 'banners') {
      const embed = new EmbedBuilder()
        .setTitle('🏞️ Banner Shop')
        .setColor(0x9b59b6)
        .setDescription(
          allBanners()
            .map((b) => `${appEmoji('gem')} **${b.priceGems}** — **${b.name}**`)
            .join('\n'),
        )
        .setFooter({ text: 'Buy & equip: /banner buy · Shows on your /profile card' });
      await interaction.reply({ embeds: [embed] });
      return;
    }

    if (sub === 'frames') {
      const embed = new EmbedBuilder()
        .setTitle('🖼️ Frame Shop')
        .setColor(0x00bcd4)
        .setDescription(
          allFrames()
            .map(
              (f) =>
                `${appEmoji('gem')} **${f.priceGems}** — **${f.name}**${f.premium ? ' ⭐ *premium*' : ''}\n` +
                `-# ${f.description}`,
            )
            .join('\n'),
        )
        .setFooter({
          text: `Buy: /frame buy · Apply: /frame apply · Earn ${GAME.gemName} from /daily and clan war seasons. Premium frames + a dye = S-grade Style!`,
        });
      await interaction.reply({ embeds: [embed] });
      return;
    }

    const embed = new EmbedBuilder()
      .setTitle('🎨 Dye Shop')
      .setColor(0xe91e63)
      .setDescription(
        allDyes()
          .map((d) => `${appEmoji('stardust')} **${d.priceDust}** — **${d.name}** \`${d.color}\``)
          .join('\n'),
      )
      .setFooter({
        text: `Buy & apply in one go: /dye apply. Dyes recolor a card's border and raise its Style grade.`,
      });
    await interaction.reply({ embeds: [embed] });
  },
};
