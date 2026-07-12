import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import { battleCooldownRemaining } from '../lib/battle';
import { normalizeCode } from '../lib/codes';
import { GAME } from '../lib/constants';
import { conditionInfo } from '../lib/condition';
import { ensureUser, prisma } from '../lib/db';
import { rarityInfo } from '../lib/rarity';
import { isSandbox } from '../lib/sandbox';
import { computeStats } from '../lib/stats';
import { formatDuration } from '../lib/time';
import type { Command } from './types';

export const battle: Command = {
  data: new SlashCommandBuilder()
    .setName('battle')
    .setDescription('Challenge another player to a card duel')
    .setContexts(InteractionContextType.Guild)
    .addUserOption((opt) =>
      opt.setName('opponent').setDescription('Who to challenge').setRequired(true),
    )
    .addStringOption((opt) =>
      opt.setName('card').setDescription('Code of YOUR card to fight with').setRequired(true),
    ),
  async execute(interaction) {
    const opponent = interaction.options.getUser('opponent', true);
    const code = normalizeCode(interaction.options.getString('card', true));

    if (opponent.bot || opponent.id === interaction.user.id) {
      await interaction.reply({ content: 'Pick a real opponent (not yourself or a bot).', flags: MessageFlags.Ephemeral });
      return;
    }

    const user = await ensureUser(interaction.user.id);
    const cooldown = battleCooldownRemaining(user.lastBattle);
    if (cooldown > 0 && !(await isSandbox(interaction.user.id))) {
      await interaction.reply({
        content: `⏳ You can battle again in **${formatDuration(cooldown)}**.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const card = await prisma.card.findUnique({ where: { code }, include: { definition: true } });
    if (!card || card.ownerId !== interaction.user.id) {
      await interaction.reply({ content: `You don't own a card with code \`${code}\`.`, flags: MessageFlags.Ephemeral });
      return;
    }
    if (card.durability <= 0) {
      await interaction.reply({
        content: `🤕 **${card.definition.name}** is injured (0% durability). Use \`/repair code:${card.code}\` first.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    if ((await isSandbox(interaction.user.id)) && !card.sandboxed) {
      await interaction.reply({
        content: '🧪 In sandbox mode you must battle with a 🧪 sandbox card (grab or pull some first).',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const stats = computeStats(card);
    const info = rarityInfo(card.definition.rarity);
    const cond = conditionInfo(card.condition);

    const embed = new EmbedBuilder()
      .setTitle('⚔️ Battle Challenge')
      .setDescription(
        `<@${interaction.user.id}> challenges <@${opponent.id}> to a duel!\n\n` +
          `**Their fighter:** ${info.emoji} **${card.definition.name}** v${card.printNumber} · ${cond.stars}\n` +
          `Power **${stats.power}** · ⚔️ ${stats.atk} · ❤️ ${stats.hp} · 💨 ${stats.spd}\n\n` +
          `Winner takes ${GAME.ticketSymbol} **${GAME.battleRewardWinTickets} ${GAME.ticketName}** + ` +
          `${GAME.dustSymbol} **${GAME.battleRewardWinDust} ${GAME.dustName}** — accept and choose your card!`,
      )
      .setColor(info.color)
      .setFooter({ text: `Waiting for ${opponent.username} to respond…` });

    const suffix = `${interaction.user.id}:${opponent.id}:${card.code}`;
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`bt:a:${suffix}`).setLabel('Accept & pick card').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`bt:d:${suffix}`).setLabel('Decline').setStyle(ButtonStyle.Danger),
    );

    await interaction.reply({ content: `<@${opponent.id}>`, embeds: [embed], components: [row] });
  },
};
