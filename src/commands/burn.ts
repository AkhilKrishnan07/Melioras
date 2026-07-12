import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import { burnValue } from '../lib/burn';
import { normalizeCode } from '../lib/codes';
import { GAME } from '../lib/constants';
import { conditionInfo } from '../lib/condition';
import { prisma } from '../lib/db';
import { morphLabel } from '../lib/morph';
import { rarityInfo } from '../lib/rarity';
import { isRealCardProtected, SANDBOX_PROTECT_MSG } from '../lib/sandbox';
import type { Command } from './types';

export const burn: Command = {
  data: new SlashCommandBuilder()
    .setName('burn')
    .setDescription(`Destroy a card for ${GAME.dustName} (rarer + better condition = more dust)`)
    .addStringOption((opt) =>
      opt.setName('code').setDescription('The card code, e.g. K7M2XA').setRequired(true),
    ),
  async execute(interaction) {
    const code = normalizeCode(interaction.options.getString('code', true));
    const card = await prisma.card.findUnique({ where: { code }, include: { definition: true } });
    if (!card || card.ownerId !== interaction.user.id) {
      await interaction.reply({ content: `You don't own a card with code \`${code}\`.`, flags: MessageFlags.Ephemeral });
      return;
    }
    if (await isRealCardProtected(interaction.user.id, card.sandboxed)) {
      await interaction.reply({ content: SANDBOX_PROTECT_MSG, flags: MessageFlags.Ephemeral });
      return;
    }

    const info = rarityInfo(card.definition.rarity);
    const cond = conditionInfo(card.condition);
    const dust = burnValue(card.definition.rarity, card.condition, card.morph);

    const embed = new EmbedBuilder()
      .setTitle('🔥 Burn this card?')
      .setDescription(
        `${info.emoji} **${card.definition.name}** \`${card.code}\` v${card.printNumber} · ${cond.stars} ${cond.label}` +
          (card.morph ? `\n🌈 **MORPH** (${morphLabel(card.morph)}) — worth ${GAME.burnMorphMult}× dust!` : '') +
          `\n\nYou'll receive ${GAME.dustSymbol} **${dust.toLocaleString()} ${GAME.dustName}**.\n` +
          `⚠️ **This permanently destroys the card.**`,
      )
      .setColor(info.color);

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`brn:c:${interaction.user.id}:${card.code}`)
        .setLabel('Burn it')
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId(`brn:x:${interaction.user.id}:${card.code}`)
        .setLabel('Keep it')
        .setStyle(ButtonStyle.Secondary),
    );

    await interaction.reply({ embeds: [embed], components: [row] });
  },
};
