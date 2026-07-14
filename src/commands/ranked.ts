import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { joinQueue, leaveQueue, queueStatus } from '../lib/matchmaking';
import type { Command } from './types';

// Queue interactions only — the actual pairing/resolution happens in the
// shard-0 matchmaker ticker (lib/matchmaking.ts), and results are announced
// in the channel you queued from.
export const ranked: Command = {
  data: new SlashCommandBuilder()
    .setName('ranked')
    .setDescription('Ranked matchmaking — queue a card and get auto-matched vs a similar rank')
    .addSubcommand((sc) =>
      sc
        .setName('join')
        .setDescription('Enter the ranked queue with a card')
        .addStringOption((opt) =>
          opt.setName('code').setDescription('The card code to fight with, e.g. K7M2XA').setRequired(true),
        ),
    )
    .addSubcommand((sc) => sc.setName('leave').setDescription('Leave the ranked queue'))
    .addSubcommand((sc) => sc.setName('status').setDescription('Check your place in the ranked queue')),
  async execute(interaction) {
    const sub = interaction.options.getSubcommand();

    if (sub === 'join') {
      if (!interaction.inGuild()) {
        await interaction.reply({ content: 'Ranked queueing only works in a server.', flags: MessageFlags.Ephemeral });
        return;
      }
      const reply = await joinQueue(
        interaction.user.id,
        interaction.options.getString('code', true),
        interaction.guildId,
        interaction.channelId,
      );
      await interaction.reply(reply.ok ? reply.message : { content: reply.message, flags: MessageFlags.Ephemeral });
      return;
    }

    const reply = sub === 'leave' ? await leaveQueue(interaction.user.id) : await queueStatus(interaction.user.id);
    await interaction.reply({ content: reply.message, flags: MessageFlags.Ephemeral });
  },
};
