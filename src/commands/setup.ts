import {
  ChannelType,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { isBotAdmin } from '../config';
import { getGuildConfig, setGuildConfig } from '../lib/guildConfig';
import type { Command } from './types';

export const setup: Command = {
  data: new SlashCommandBuilder()
    .setName('setup')
    .setDescription('Configure card drops for this server (admins only)')
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((sub) =>
      sub
        .setName('channel')
        .setDescription('Send all drops to a specific channel (omit to drop where chat is active)')
        .addChannelOption((opt) =>
          opt
            .setName('channel')
            .setDescription('The drop channel; leave empty to clear')
            .addChannelTypes(ChannelType.GuildText),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('frequency')
        .setDescription('How many messages of activity trigger a drop')
        .addIntegerOption((opt) =>
          opt
            .setName('messages')
            .setDescription('Messages per drop (5–200)')
            .setRequired(true)
            .setMinValue(5)
            .setMaxValue(200),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('cooldown')
        .setDescription('Minimum seconds between drops')
        .addIntegerOption((opt) =>
          opt
            .setName('seconds')
            .setDescription('Cooldown in seconds (30–3600)')
            .setRequired(true)
            .setMinValue(30)
            .setMaxValue(3600),
        ),
    )
    .addSubcommand((sub) => sub.setName('view').setDescription('Show current drop settings')),
  async execute(interaction) {
    // Hard gate beyond Discord's default-permission hint: server managers or
    // bot admins only — drop configuration is private, Mazoku-style.
    const canManage = interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) ?? false;
    if (!canManage && !isBotAdmin(interaction.user.id)) {
      await interaction.reply({
        content: '🔒 Drop configuration is restricted to server managers and bot admins.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const guildId = interaction.guildId!;
    const sub = interaction.options.getSubcommand();

    if (sub === 'channel') {
      const channel = interaction.options.getChannel('channel');
      await setGuildConfig(guildId, { dropChannelId: channel?.id ?? null });
      await interaction.reply({
        content: channel
          ? `✅ Drops will now appear in <#${channel.id}>.`
          : '✅ Drops will now appear in whichever channel is active.',
        flags: MessageFlags.Ephemeral,
      });
    } else if (sub === 'frequency') {
      const messages = interaction.options.getInteger('messages', true);
      await setGuildConfig(guildId, { messagesPerDrop: messages });
      await interaction.reply({
        content: `✅ A drop will now spawn every **${messages}** messages of activity.`,
        flags: MessageFlags.Ephemeral,
      });
    } else if (sub === 'cooldown') {
      const seconds = interaction.options.getInteger('seconds', true);
      await setGuildConfig(guildId, { dropCooldownSec: seconds });
      await interaction.reply({
        content: `✅ Minimum time between drops is now **${seconds}s**.`,
        flags: MessageFlags.Ephemeral,
      });
    } else {
      const cfg = await getGuildConfig(guildId);
      await interaction.reply({
        content: [
          '**Drop settings**',
          `Channel: ${cfg.dropChannelId ? `<#${cfg.dropChannelId}>` : '*wherever chat is active*'}`,
          `Frequency: every **${cfg.messagesPerDrop}** messages`,
          `Cooldown: **${cfg.dropCooldownSec}s** between drops`,
        ].join('\n'),
        flags: MessageFlags.Ephemeral,
      });
    }
  },
};
