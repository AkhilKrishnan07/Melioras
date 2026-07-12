import { EmbedBuilder, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { GAME } from '../lib/constants';
import { ensureUser, prisma } from '../lib/db';
import { appEmoji } from '../lib/emojis';
import { pullAgainRow } from '../lib/gacha';
import { isSandbox } from '../lib/sandbox';
import { formatDuration, msUntilPstMidnight, sameDayPst } from '../lib/time';
import type { Command } from './types';

export const daily: Command = {
  data: new SlashCommandBuilder()
    .setName('daily')
    .setDescription(`Claim your daily ${GAME.ticketName} and ${GAME.dustName}`),
  async execute(interaction) {
    const user = await ensureUser(interaction.user.id);

    // Dailies reset at midnight PST (sandbox testers ignore the gate entirely)
    if (!(await isSandbox(interaction.user.id)) && user.lastDaily && sameDayPst(user.lastDaily, new Date())) {
      await interaction.reply({
        content: `⏳ You already claimed today — dailies reset at **midnight PST**, in **${formatDuration(msUntilPstMidnight())}**.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const updated = await prisma.user.update({
      where: { id: interaction.user.id },
      data: {
        tickets: { increment: GAME.dailyTickets },
        balance: { increment: GAME.dailyDust },
        gems: { increment: GAME.dailyGems },
        lastDaily: new Date(),
      },
    });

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
