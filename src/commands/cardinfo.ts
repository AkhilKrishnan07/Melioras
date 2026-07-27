// Karuta k!ci-style card inspector, plus provenance: full ownership and
// trade history, sourced from the insert-only CardEvent log.
import { AttachmentBuilder, EmbedBuilder, MessageFlags, SlashCommandBuilder, time } from 'discord.js';
import { panelConfig, panelEnabled } from '../config';
import { normalizeCode } from '../lib/codes';
import { conditionInfo } from '../lib/condition';
import { REASON_LABEL } from '../lib/cardHistory';
import { GAME } from '../lib/constants';
import { prisma } from '../lib/db';
import { morphLabel } from '../lib/morph';
import { rarityInfo } from '../lib/rarity';
import { renderCard } from '../lib/render';
import { computeStats } from '../lib/stats';
import { sourceLinksLine } from '../lib/lookupView';
import type { Command } from './types';

const REASON_EMOJI: Record<string, string> = { pull: '🎰', grab: '🎯', trade: '🔄', admin_gift: '🎁' };
const HISTORY_LIMIT = 10;

function isPublicUrl(url: string): boolean {
  return !url.includes('127.0.0.1') && !url.includes('localhost');
}

export const cardinfo: Command = {
  data: new SlashCommandBuilder()
    .setName('cardinfo')
    .setDescription("A card's full provenance: claim info, owner history, and trade log")
    .addStringOption((opt) =>
      opt.setName('code').setDescription('The card code, e.g. K7M2XA').setRequired(true),
    ),
  async execute(interaction) {
    const code = normalizeCode(interaction.options.getString('code', true));
    const card = await prisma.card.findUnique({ where: { code }, include: { definition: { include: { character: true } }, frame: true, dye: true } });
    if (!card) {
      await interaction.reply({ content: `No card found with code \`${code}\`.`, flags: MessageFlags.Ephemeral });
      return;
    }

    await interaction.deferReply();
    const [historyCount, tradeCount, events, originEvent] = await Promise.all([
      prisma.cardEvent.count({ where: { cardId: card.id } }),
      prisma.cardEvent.count({ where: { cardId: card.id, reason: 'trade' } }),
      prisma.cardEvent.findMany({
        where: { cardId: card.id },
        orderBy: { createdAt: 'desc' },
        take: HISTORY_LIMIT,
      }),
      // Fetched separately (not derived from `events`) so it's correct even
      // when the card has more history than HISTORY_LIMIT.
      prisma.cardEvent.findFirst({ where: { cardId: card.id }, orderBy: { createdAt: 'asc' } }),
    ]);

    const info = rarityInfo(card.definition.rarity);
    const cond = conditionInfo(card.condition);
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

    const originLine = originEvent
      ? `${REASON_EMOJI[originEvent.reason] ?? '❔'} ${REASON_LABEL[originEvent.reason as keyof typeof REASON_LABEL] ?? originEvent.reason} · ${time(originEvent.createdAt, 'R')}`
      : '*No record — this card predates history tracking.*';

    const historyLines = events.map((e) => {
      const emoji = REASON_EMOJI[e.reason] ?? '❔';
      const label = REASON_LABEL[e.reason as keyof typeof REASON_LABEL] ?? e.reason;
      const path = e.fromUserId ? `<@${e.fromUserId}> → <@${e.toUserId}>` : `→ <@${e.toUserId}>`;
      return `${emoji} **${label}** ${path} · ${time(e.createdAt, 'R')}`;
    });
    if (historyCount > HISTORY_LIMIT) {
      historyLines.push(`-# +${historyCount - HISTORY_LIMIT} earlier event${historyCount - HISTORY_LIMIT === 1 ? '' : 's'}`);
    }

    const embed = new EmbedBuilder()
      .setTitle(`${info.emoji} ${card.definition.name}${card.morph ? ' 🌈' : ''}${stats.injured ? ' 🤕' : ''}${card.sandboxed ? ' 🧪' : ''}`)
      .setDescription(
        `**${card.definition.series}** · ${info.label} · \`${card.code}\`\n` +
          `v${card.printNumber} of ${card.definition.totalPrints} · ${cond.stars} ${cond.label}` +
          (card.morph ? `\n🌈 **MORPH** — ${morphLabel(card.morph)}` : ''),
      )
      .addFields(
        { name: 'Current owner', value: card.ownerId ? `<@${card.ownerId}>` : '*Unowned*', inline: true },
        { name: 'Minted', value: time(card.createdAt, 'R'), inline: true },
        {
          name: 'Claim speed',
          value: card.claimMs !== null ? `${(card.claimMs / 1000).toFixed(1)}s` : '*N/A*',
          inline: true,
        },
        { name: 'Origin', value: originLine },
        {
          name: `📜 Ownership history${historyCount > 0 ? ` (${historyCount} event${historyCount === 1 ? '' : 's'}, ${tradeCount} trade${tradeCount === 1 ? '' : 's'})` : ''}`,
          value: historyLines.length > 0 ? historyLines.join('\n') : '*No history recorded yet.*',
        },
        {
          name: 'Quick stats',
          value: `Power **${stats.power}** · Lv${card.level}/${GAME.maxCardLevel} · Durability ${card.durability}% · Use \`/view\` for full grades`,
        },
        ...(sourceLinksLine(card.definition.character?.sourceUrl ?? null, card.definition.character?.seriesUrl ?? null)
          ? [{ name: 'Source', value: sourceLinksLine(card.definition.character?.sourceUrl ?? null, card.definition.character?.seriesUrl ?? null) }]
          : []),
      )
      .setColor(info.color)
      .setImage('attachment://card.png');

    if (panelEnabled && isPublicUrl(panelConfig.publicUrl)) {
      embed.setFooter({ text: `Full history: ${panelConfig.publicUrl}/card/${card.code}` });
    }

    await interaction.editReply({ embeds: [embed], files: [new AttachmentBuilder(image, { name: 'card.png' })] });
  },
};
