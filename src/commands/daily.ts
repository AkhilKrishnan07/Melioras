import { EmbedBuilder, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { GAME } from '../lib/constants';
import { claimDaily } from '../lib/daily';
import { appEmoji } from '../lib/emojis';
import { pullAgainRow } from '../lib/gacha';
import type { Command } from './types';

export const daily: Command = {
  data: new SlashCommandBuilder()
    .setName('daily')
    .setDescription(`Claim your daily ${GAME.ticketName} and ${GAME.dustName}`),
  async execute(interaction) {
    const result = await claimDaily(interaction.user.id);
    if (!result.ok || !result.user) {
      await interaction.reply({ content: `⏳ ${result.message}`, flags: MessageFlags.Ephemeral });
      return;
    }
    const updated = result.user;

    const embed = new EmbedBuilder()
      .setTitle('🌅 Daily Rewards')
      .setColor(0xf1c40f)
      .setThumbnail(interaction.user.displayAvatarURL())
      .setDescription(
        `${appEmoji('ticket')} **+${GAME.dailyTickets} ${GAME.ticketName}**\n` +
          `${appEmoji('stardust')} **+${GAME.dailyDust} ${GAME.dustName}**\n` +
          `${appEmoji('gem')} **+${GAME.dailyGems} ${GAME.gemName}**`,
      )
      .addFields({
        name: 'Your wallet',
        value:
          `${appEmoji('ticket')} ${updated.tickets.toLocaleString()} · ` +
          `${appEmoji('stardust')} ${updated.balance.toLocaleString()} · ` +
          `${appEmoji('gem')} ${updated.gems.toLocaleString()}`,
      })
      .setFooter({ text: 'Resets at midnight PST!' });

    await interaction.reply({ embeds: [embed], components: [pullAgainRow()] });
  },
};
