// Quick Draw: wait for the signal, then strike within the reaction window.
// Difficulty scales with level: the window shrinks. Clicking early fails.
//
// customId: tg:r:<userId>:<code>:<fromLevel>:<phase>:<signalAtMs>
//   phase w = waiting (clicking = too eager, fail)
//   phase g = go (clicked within window(level) of signalAtMs = success)
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
} from 'discord.js';
import { GAME } from '../constants';
import { applyLevelUp } from './registry';
import type { Minigame, TrainingCard } from './types';

function windowMs(level: number): number {
  return Math.max(1200, 3200 - level * 220); // Lv1: ~3.0s … Lv9: ~1.2s
}

function baseEmbed(card: TrainingCard, level: number, cost: number): EmbedBuilder {
  return new EmbedBuilder()
    .setTitle(`🗡️ Quick Draw — ${card.definition.name} Lv${level} → Lv${level + 1}`)
    .setColor(0x00bcd4)
    .setFooter({ text: `Training fee: ${cost} ${GAME.dustName} (non-refundable)` });
}

export const reflexGame: Minigame = {
  id: 'reflex',
  code: 'r',
  name: 'Quick Draw',
  description: 'Wait for the signal, then strike — fast.',

  async start(interaction: ChatInputCommandInteraction, card: TrainingCard, level: number, cost: number) {
    const suffix = `${interaction.user.id}:${card.code}:${level}`;
    await interaction.reply({
      embeds: [
        baseEmbed(card, level, cost).setDescription(
          `Steady… wait for the signal. Strike too early and you fail.\n` +
            `Reaction window at this level: **${(windowMs(level) / 1000).toFixed(2)}s**`,
        ),
      ],
      components: [
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder().setCustomId(`tg:r:${suffix}:w:0`).setLabel('… wait …').setStyle(ButtonStyle.Secondary),
        ),
      ],
    });

    const delay = 2000 + Math.random() * 2500;
    setTimeout(() => {
      void interaction
        .editReply({
          embeds: [baseEmbed(card, level, cost).setDescription('# ⚡ STRIKE NOW!')],
          components: [
            new ActionRowBuilder<ButtonBuilder>().addComponents(
              new ButtonBuilder()
                .setCustomId(`tg:r:${suffix}:g:${Date.now()}`)
                .setLabel('STRIKE!')
                .setStyle(ButtonStyle.Danger),
            ),
          ],
        })
        .catch(() => {});
    }, delay);
  },

  async onButton(interaction: ButtonInteraction, parts: string[]) {
    const [userId, code, levelStr, phase, signalStr] = parts;
    if (interaction.user.id !== userId) {
      await interaction.reply({ content: "This isn't your training session.", flags: MessageFlags.Ephemeral });
      return;
    }
    const fromLevel = Number.parseInt(levelStr, 10);
    const embed = EmbedBuilder.from(interaction.message.embeds[0]);

    if (phase === 'w') {
      await interaction.update({
        embeds: [embed.setColor(0xe74c3c).setDescription('❌ Too eager — you struck before the signal! Training failed.')],
        components: [],
      });
      return;
    }

    const elapsed = Date.now() - Number.parseInt(signalStr, 10);
    const window = windowMs(fromLevel);
    if (elapsed > window) {
      await interaction.update({
        embeds: [
          embed
            .setColor(0xe74c3c)
            .setDescription(
              `❌ Too slow — **${(elapsed / 1000).toFixed(2)}s** (needed under ${(window / 1000).toFixed(2)}s). Training failed.`,
            ),
        ],
        components: [],
      });
      return;
    }

    const leveled = await applyLevelUp(code, userId, fromLevel);
    await interaction.update({
      embeds: [
        embed
          .setColor(leveled ? 0x2ecc71 : 0x95a5a6)
          .setDescription(
            leveled
              ? `🎉 **${(elapsed / 1000).toFixed(2)}s** — lightning fast! The card reached **Lv${fromLevel + 1}** — its attacks hit harder now.`
              : 'Fast — but this session was stale (the card already changed). No level gained.',
          ),
      ],
      components: [],
    });
  },
};
