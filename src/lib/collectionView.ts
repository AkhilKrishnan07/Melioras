import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  EmbedBuilder,
} from 'discord.js';
import { conditionInfo } from './condition';
import { GAME } from './constants';
import { prisma } from './db';
import { rarityEmoji } from './emojis';

// Pagination is stateless: `col:<targetUserId>:<page>` in the button customId
// carries everything needed, so pages work after restarts and across shards.

export async function buildCollectionPage(targetId: string, targetName: string, page: number) {
  const pageSize = GAME.collectionPageSize;
  const total = await prisma.card.count({ where: { ownerId: targetId } });
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const clampedPage = Math.min(Math.max(page, 0), totalPages - 1);

  const cards = await prisma.card.findMany({
    where: { ownerId: targetId },
    include: { definition: true },
    orderBy: { createdAt: 'desc' },
    skip: clampedPage * pageSize,
    take: pageSize,
  });

  const lines = cards.map((card) => {
    const cond = conditionInfo(card.condition);
    const level = card.level > 1 ? ` · Lv${card.level}` : '';
    const morph = card.morph ? ' 🌈' : '';
    const injured = card.durability <= 0 ? ' 🤕' : '';
    const sandboxed = card.sandboxed ? ' 🧪' : '';
    return `${rarityEmoji(card.definition.rarity)} \`${card.code}\` **${card.definition.name}** · v${card.printNumber} · ${cond.stars}${level}${morph}${injured}${sandboxed}`;
  });

  const embed = new EmbedBuilder()
    .setTitle(`🎴 ${targetName}'s Collection`)
    .setDescription(lines.length > 0 ? lines.join('\n') : '*No cards yet. Grab some drops or use /pull!*')
    .setColor(0x5865f2)
    .setFooter({ text: `Page ${clampedPage + 1}/${totalPages} · ${total} card${total === 1 ? '' : 's'}` });

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`col:${targetId}:${clampedPage - 1}`)
      .setLabel('◀')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(clampedPage === 0),
    new ButtonBuilder()
      .setCustomId(`col:${targetId}:${clampedPage + 1}`)
      .setLabel('▶')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(clampedPage >= totalPages - 1),
  );

  return { embeds: [embed], components: total > pageSize ? [row] : [] };
}

export async function handleCollectionButton(interaction: ButtonInteraction, parts: string[]): Promise<void> {
  const [targetId, pageStr] = parts;
  const page = Number.parseInt(pageStr, 10) || 0;
  const targetUser = await interaction.client.users.fetch(targetId).catch(() => null);
  const view = await buildCollectionPage(targetId, targetUser?.username ?? 'Unknown', page);
  await interaction.update(view);
}
