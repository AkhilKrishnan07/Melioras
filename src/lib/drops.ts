import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  EmbedBuilder,
  Message,
  MessageFlags,
  SendableChannels,
} from 'discord.js';
import { GAME } from './constants';
import { conditionInfo } from './condition';
import { ensureUser, prisma } from './db';
import { rarityEmoji } from './emojis';
import { getGuildConfig } from './guildConfig';
import { mintCard, randomDefinition } from './mint';
import { morphLabel } from './morph';
import { rarityInfo, rollRarity } from './rarity';
import { renderCard, renderDropRow } from './render';
import { isSandbox } from './sandbox';
import { formatDuration } from './time';

// Per-guild message counters. In-memory is correct here: Discord assigns each
// guild to exactly one shard, so a guild's counter always lives in one process.
const guildActivity = new Map<string, { count: number; lastDropAt: number }>();

/** Called for every guild message; spawns a drop when the activity threshold is met. */
export async function handleActivity(message: Message): Promise<void> {
  if (!message.guildId || message.author.bot) return;

  const state = guildActivity.get(message.guildId) ?? { count: 0, lastDropAt: 0 };
  state.count++;
  guildActivity.set(message.guildId, state);

  const cfg = await getGuildConfig(message.guildId);
  if (state.count < cfg.messagesPerDrop) return;
  // Sandbox testers chatting can force drops past the guild cooldown
  if (Date.now() - state.lastDropAt < cfg.dropCooldownSec * 1000 && !(await isSandbox(message.author.id))) return;

  state.count = 0;
  state.lastDropAt = Date.now();

  const guild = message.guild!;
  let channel: SendableChannels | null = message.channel.isSendable() ? message.channel : null;
  if (cfg.dropChannelId) {
    const configured = guild.channels.cache.get(cfg.dropChannelId);
    if (configured && configured.isTextBased() && configured.isSendable()) channel = configured;
  }
  if (!channel) return;

  try {
    await spawnDrop(channel, guild.id);
  } catch (err) {
    console.error(`Failed to spawn drop in guild ${message.guildId}:`, err);
  }
}

/**
 * Spawn a drop in a channel. With `buyerId` set (ticket-bought /drop), the
 * buyer gets an exclusive grab window before everyone else can claim.
 */
export async function spawnDrop(channel: SendableChannels, guildId: string, buyerId?: string): Promise<void> {
  // Pick N distinct-ish definitions by rolling rarity independently per slot
  const definitions = [];
  for (let i = 0; i < GAME.dropSize; i++) {
    const def = await randomDefinition(prisma, rollRarity());
    if (def) definitions.push(def);
  }
  if (definitions.length === 0) return; // DB not seeded yet

  const drop = await prisma.drop.create({
    data: {
      guildId,
      channelId: channel.id,
      buyerId: buyerId ?? null,
      expiresAt: new Date(Date.now() + GAME.dropLifetimeSec * 1000),
      items: {
        create: definitions.map((def, slot) => ({ slot, definitionId: def.id })),
      },
    },
  });

  const image = await renderDropRow(definitions);
  const attachment = new AttachmentBuilder(image, { name: 'drop.png' });

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    definitions.map((def, slot) =>
      new ButtonBuilder()
        .setCustomId(`grab:${drop.id}:${slot}`)
        .setLabel(def.name)
        .setEmoji(rarityEmoji(def.rarity))
        .setStyle(ButtonStyle.Secondary),
    ),
  );

  // Ping users who wishlisted any of the dropped characters
  const wishers = await prisma.wishlist.findMany({
    where: { definitionId: { in: definitions.map((d) => d.id) } },
    distinct: ['userId'],
    take: GAME.wishlistPingMax,
  });
  const wishlistPing =
    wishers.length > 0 ? `\n🔔 Wishlist alert: ${wishers.map((w) => `<@${w.userId}>`).join(' ')}` : '';

  const header = buyerId
    ? `🎟️ **An extra drop appears!** <@${buyerId}> bought it and has first pick for ` +
      `**${GAME.dropBuyerGraceSec}s**, then it's a free-for-all. Expires in ${GAME.dropLifetimeSec}s.`
    : `🎴 **A card drop has appeared!** First come, first served — grab one below. ` +
      `Expires in ${GAME.dropLifetimeSec}s.`;

  const sent = await channel.send({
    content: header + wishlistPing,
    files: [attachment],
    components: [row],
  });

  await prisma.drop.update({ where: { id: drop.id }, data: { messageId: sent.id } });

  // Best-effort: disable buttons after expiry. Claims are still validated
  // against expiresAt in the DB, so a missed edit can't be exploited.
  setTimeout(() => {
    void expireDropMessage(drop.id, sent).catch(() => {});
  }, GAME.dropLifetimeSec * 1000);
}

async function expireDropMessage(dropId: string, message: Message): Promise<void> {
  const items = await prisma.dropItem.findMany({
    where: { dropId },
    include: { definition: true },
    orderBy: { slot: 'asc' },
  });
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    items.map((item) =>
      new ButtonBuilder()
        .setCustomId(`grab:${dropId}:${item.slot}`)
        .setLabel(item.claimedById ? `${item.definition.name} — claimed` : item.definition.name)
        .setStyle(item.claimedById ? ButtonStyle.Success : ButtonStyle.Secondary)
        .setDisabled(true),
    ),
  );
  await message.edit({ content: '🎴 This drop has expired.', components: [row] });
}

/** Handle a grab button click. First successful conditional update wins the card. */
export async function handleGrab(interaction: ButtonInteraction, dropId: string, slot: number): Promise<void> {
  const item = await prisma.dropItem.findUnique({
    where: { dropId_slot: { dropId, slot } },
    include: { definition: true, drop: true },
  });
  if (!item) {
    await interaction.reply({ content: 'That drop no longer exists.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (item.drop.expiresAt < new Date()) {
    await interaction.reply({ content: 'This drop has expired.', flags: MessageFlags.Ephemeral });
    return;
  }
  // Bought drops: the buyer has an exclusive grab window
  if (item.drop.buyerId && item.drop.buyerId !== interaction.user.id) {
    const graceEnd = item.drop.createdAt.getTime() + GAME.dropBuyerGraceSec * 1000;
    if (Date.now() < graceEnd) {
      await interaction.reply({
        content: `🎟️ <@${item.drop.buyerId}> bought this drop and has first pick for **${Math.ceil((graceEnd - Date.now()) / 1000)}s** — try again in a moment!`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
  }
  if (item.claimedById) {
    await interaction.reply({ content: 'Too slow — that card was already claimed!', flags: MessageFlags.Ephemeral });
    return;
  }

  const user = await ensureUser(interaction.user.id);
  const inSandbox = await isSandbox(interaction.user.id);
  if (user.lastGrab && !inSandbox) {
    const readyAt = user.lastGrab.getTime() + GAME.grabCooldownSec * 1000;
    if (readyAt > Date.now()) {
      await interaction.reply({
        content: `⏳ You can grab another card in **${formatDuration(readyAt - Date.now())}**.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
  }

  // Claim speed feeds the card's Swiftness stat — fast fingers mint
  // stronger cards, exactly like Karuta rewards quick grabs.
  const claimMs = Math.max(0, Date.now() - item.drop.createdAt.getTime());

  let card;
  try {
    card = await prisma.$transaction(async (tx) => {
      // Atomic claim: only one concurrent click can flip claimedById from null.
      const claimed = await tx.dropItem.updateMany({
        where: { id: item.id, claimedById: null },
        data: { claimedById: interaction.user.id },
      });
      if (claimed.count === 0) throw new ClaimRaceError();

      const minted = await mintCard(tx, item.definitionId, interaction.user.id, claimMs, inSandbox, 'grab');
      await tx.dropItem.update({ where: { id: item.id }, data: { cardId: minted.id } });
      await tx.user.update({ where: { id: interaction.user.id }, data: { lastGrab: new Date() } });
      return minted;
    });
  } catch (err) {
    if (err instanceof ClaimRaceError) {
      await interaction.reply({ content: 'Too slow — that card was already claimed!', flags: MessageFlags.Ephemeral });
      return;
    }
    throw err;
  }

  // Refresh the drop message buttons to show the claim, then announce publicly.
  const items = await prisma.dropItem.findMany({
    where: { dropId },
    include: { definition: true },
    orderBy: { slot: 'asc' },
  });
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    items.map((it) =>
      new ButtonBuilder()
        .setCustomId(`grab:${dropId}:${it.slot}`)
        .setLabel(it.claimedById ? `${it.definition.name} — claimed` : it.definition.name)
        .setEmoji(rarityEmoji(it.definition.rarity))
        .setStyle(it.claimedById ? ButtonStyle.Success : ButtonStyle.Secondary)
        .setDisabled(Boolean(it.claimedById)),
    ),
  );
  await interaction.update({ components: [row] });

  const info = rarityInfo(card.definition.rarity);
  const cond = conditionInfo(card.condition);
  const image = await renderCard({
    ...card.definition,
    printNumber: card.printNumber,
    condition: card.condition,
    morph: card.morph,
  });
  const embed = new EmbedBuilder()
    .setTitle(`${info.emoji} ${card.definition.name}${card.morph ? ' 🌈' : ''} — claimed!`)
    .setDescription(
      `${rarityEmoji(card.definition.rarity)} **${info.label}** · *${card.definition.series}*\n` +
        `\`${card.code}\` · Version **v${card.printNumber}** · ${cond.stars} ${cond.label}\n` +
        (card.morph ? `🌈 **MORPH!** ${morphLabel(card.morph)} — a rare color variant!\n` : '') +
        `Grabbed by <@${interaction.user.id}> in **${(claimMs / 1000).toFixed(1)}s**`,
    )
    .setColor(info.color)
    .setImage('attachment://grab.png');
  await interaction.followUp({
    embeds: [embed],
    files: [new AttachmentBuilder(image, { name: 'grab.png' })],
  });
}

class ClaimRaceError extends Error {}
