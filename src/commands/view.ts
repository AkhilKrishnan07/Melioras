import { AttachmentBuilder, EmbedBuilder, MessageFlags, SlashCommandBuilder, time } from 'discord.js';
import { normalizeCode } from '../lib/codes';
import { conditionInfo } from '../lib/condition';
import { GAME } from '../lib/constants';
import { frameInfo } from '../lib/cosmetics';
import { dyeLabel } from '../lib/dyeGen';
import { prisma } from '../lib/db';
import { morphLabel } from '../lib/morph';
import { rarityInfo } from '../lib/rarity';
import { renderCard } from '../lib/render';
import { computeStats, durabilityBar, formatGrades } from '../lib/stats';
import { sourceLinksLine } from '../lib/lookupView';
import type { Command } from './types';

export const view: Command = {
  data: new SlashCommandBuilder()
    .setName('view')
    .setDescription('View a card by its code')
    .addStringOption((opt) =>
      opt.setName('code').setDescription('The card code, e.g. K7M2XA').setRequired(true),
    ),
  async execute(interaction) {
    const code = normalizeCode(interaction.options.getString('code', true));
    const card = await prisma.card.findUnique({
      where: { code },
      include: { definition: { include: { character: true } }, frame: true, dye: true },
    });
    if (!card) {
      await interaction.reply({ content: `No card found with code \`${code}\`.`, flags: MessageFlags.Ephemeral });
      return;
    }

    await interaction.deferReply();
    const info = rarityInfo(card.definition.rarity);
    const cond = conditionInfo(card.condition);
    const frameDef = frameInfo(card.frame?.frameSlug);
    const stats = computeStats({ ...card, frameSlug: card.frame?.frameSlug ?? null, hasDye: Boolean(card.dye) });
    const image = await renderCard({
      ...card.definition,
      printNumber: card.printNumber,
      condition: card.condition,
      level: card.level,
      frameSlug: card.frame?.frameSlug ?? null,
      dye: card.dye,
      morph: card.morph,
    });
    const attachment = new AttachmentBuilder(image, { name: 'card.png' });

    const embed = new EmbedBuilder()
      .setTitle(`${info.emoji} ${card.definition.name}${card.morph ? ' 🌈' : ''}${stats.injured ? ' 🤕' : ''}${card.sandboxed ? ' 🧪' : ''}`)
      .setDescription(
        `**${card.definition.series}** · ${info.label}` +
          (card.morph ? `\n🌈 **MORPH** — ${morphLabel(card.morph)}` : ''),
      )
      .addFields(
        { name: 'Code', value: `\`${card.code}\``, inline: true },
        { name: 'Version', value: `v${card.printNumber} of ${card.definition.totalPrints}`, inline: true },
        { name: 'Condition', value: `${cond.stars} ${cond.label}`, inline: true },
        { name: 'Level', value: `⚔️ ${card.level}/${GAME.maxCardLevel}`, inline: true },
        { name: 'Owner', value: card.ownerId ? `<@${card.ownerId}>` : '*Unowned*', inline: true },
        { name: 'Minted', value: time(card.createdAt, 'R'), inline: true },
        {
          name: 'Claim speed',
          value: card.claimMs !== null ? `${(card.claimMs / 1000).toFixed(1)}s` : '*Gacha pull*',
          inline: true,
        },
        { name: 'Grades', value: formatGrades(stats) },
        {
          name: 'Cosmetics',
          value:
            `${frameDef ? `🖼️ ${frameDef.name}${frameDef.premium ? ' ⭐' : ''}` : '*No frame*'} · ` +
            `${card.dye ? `🎨 ${dyeLabel(card.dye)}` : '*No dye*'}`,
        },
        {
          name: 'Combat',
          value: `Power **${stats.power}** · ⚔️ ${stats.atk} ATK · ❤️ ${stats.hp} HP · 💨 ${stats.spd} SPD`,
          inline: true,
        },
        { name: 'Durability', value: durabilityBar(card.durability), inline: true },
        ...(sourceLinksLine(card.definition.character?.sourceUrl ?? null, card.definition.character?.seriesUrl ?? null)
          ? [{ name: 'Source', value: sourceLinksLine(card.definition.character?.sourceUrl ?? null, card.definition.character?.seriesUrl ?? null) }]
          : []),
      )
      .setColor(info.color)
      .setImage('attachment://card.png');

    await interaction.editReply({ embeds: [embed], files: [attachment] });
  },
};
