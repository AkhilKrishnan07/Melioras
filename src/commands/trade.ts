import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import { normalizeCode } from '../lib/codes';
import { prisma } from '../lib/db';
import { rarityInfo } from '../lib/rarity';
import { isSandbox } from '../lib/sandbox';
import type { Command } from './types';

export const trade: Command = {
  data: new SlashCommandBuilder()
    .setName('trade')
    .setDescription('Offer a card trade to another player')
    .setContexts(InteractionContextType.Guild)
    .addUserOption((opt) =>
      opt.setName('with').setDescription('Who you want to trade with').setRequired(true),
    )
    .addStringOption((opt) =>
      opt.setName('give').setDescription('Code of YOUR card to give').setRequired(true),
    )
    .addStringOption((opt) =>
      opt.setName('receive').setDescription("Code of THEIR card you want").setRequired(true),
    ),
  async execute(interaction) {
    const target = interaction.options.getUser('with', true);
    const giveCode = normalizeCode(interaction.options.getString('give', true));
    const receiveCode = normalizeCode(interaction.options.getString('receive', true));

    if (target.bot || target.id === interaction.user.id) {
      await interaction.reply({ content: 'Pick a real trade partner (not yourself or a bot).', flags: MessageFlags.Ephemeral });
      return;
    }
    if ((await isSandbox(interaction.user.id)) || (await isSandbox(target.id))) {
      await interaction.reply({
        content: '🧪 Trading is disabled while either player is in sandbox mode — sandbox items can never leak out.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    if (giveCode === receiveCode) {
      await interaction.reply({ content: 'Those are the same card.', flags: MessageFlags.Ephemeral });
      return;
    }

    const [giveCard, receiveCard] = await Promise.all([
      prisma.card.findUnique({ where: { code: giveCode }, include: { definition: true } }),
      prisma.card.findUnique({ where: { code: receiveCode }, include: { definition: true } }),
    ]);

    if (!giveCard || giveCard.ownerId !== interaction.user.id) {
      await interaction.reply({ content: `You don't own a card with code \`${giveCode}\`.`, flags: MessageFlags.Ephemeral });
      return;
    }
    if (!receiveCard || receiveCard.ownerId !== target.id) {
      await interaction.reply({
        content: `${target.username} doesn't own a card with code \`${receiveCode}\`.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const giveInfo = rarityInfo(giveCard.definition.rarity);
    const receiveInfo = rarityInfo(receiveCard.definition.rarity);

    const embed = new EmbedBuilder()
      .setTitle('🔄 Trade Offer')
      .setDescription(`<@${interaction.user.id}> wants to trade with <@${target.id}>`)
      .addFields(
        {
          name: `${interaction.user.username} gives`,
          value: `${giveInfo.emoji} **${giveCard.definition.name}** \`${giveCard.code}\` v${giveCard.printNumber}`,
          inline: true,
        },
        {
          name: `${target.username} gives`,
          value: `${receiveInfo.emoji} **${receiveCard.definition.name}** \`${receiveCard.code}\` v${receiveCard.printNumber}`,
          inline: true,
        },
      )
      .setColor(0xf39c12)
      .setFooter({ text: `Waiting for ${target.username} to respond…` });

    // All trade state lives in the customId — stateless and restart-safe.
    const suffix = `${interaction.user.id}:${target.id}:${giveCode}:${receiveCode}`;
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`tr:a:${suffix}`).setLabel('Accept').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`tr:d:${suffix}`).setLabel('Decline').setStyle(ButtonStyle.Danger),
    );

    await interaction.reply({ content: `<@${target.id}>`, embeds: [embed], components: [row] });
  },
};
