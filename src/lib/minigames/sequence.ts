// Memory Trial: memorize an emoji sequence, then repeat it with buttons.
// Difficulty scales with level: longer sequences, less time to memorize.
//
// customId: tg:s:<userId>:<code>:<seq>:<idx>:<fromLevel>:<letter>
// The whole game state (sequence + progress) rides in the customId, so the
// game survives restarts and works on any shard.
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

const PALETTE: Record<string, string> = { R: '🔴', G: '🟢', B: '🔵', Y: '🟡' };
const LETTERS = Object.keys(PALETTE);

function sequenceLength(level: number): number {
  return Math.min(8, 3 + Math.floor(level / 2)); // Lv1: 3 … Lv9: 7
}

function memorizeMs(level: number): number {
  return Math.max(3000, 8000 - level * 500); // Lv1: 7.5s … Lv9: 3.5s
}

function buildButtons(userId: string, code: string, seq: string, idx: number, fromLevel: number, disabled: boolean) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    LETTERS.map((letter) =>
      new ButtonBuilder()
        .setCustomId(`tg:s:${userId}:${code}:${seq}:${idx}:${fromLevel}:${letter}`)
        .setEmoji(PALETTE[letter])
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(disabled),
    ),
  );
}

function progressBar(idx: number, total: number): string {
  return '✅'.repeat(idx) + '⬜'.repeat(total - idx);
}

function baseEmbed(card: TrainingCard, level: number, cost: number): EmbedBuilder {
  return new EmbedBuilder()
    .setTitle(`🧠 Memory Trial — ${card.definition.name} Lv${level} → Lv${level + 1}`)
    .setColor(0x9b59b6)
    .setFooter({ text: `Training fee: ${cost} ${GAME.dustName} (non-refundable)` });
}

export const sequenceGame: Minigame = {
  id: 'sequence',
  code: 's',
  name: 'Memory Trial',
  description: 'Memorize the sequence, then repeat it.',

  async start(interaction: ChatInputCommandInteraction, card: TrainingCard, level: number, cost: number) {
    const length = sequenceLength(level);
    const seq = Array.from({ length }, () => LETTERS[Math.floor(Math.random() * LETTERS.length)]).join('');
    const showMs = memorizeMs(level);

    await interaction.reply({
      embeds: [
        baseEmbed(card, level, cost).setDescription(
          `Memorize this sequence — you have **${(showMs / 1000).toFixed(1)}s**:\n\n` +
            `# ${seq.split('').map((l) => PALETTE[l]).join(' ')}`,
        ),
      ],
      components: [buildButtons(interaction.user.id, card.code, seq, 0, level, true)],
    });

    setTimeout(() => {
      void interaction
        .editReply({
          embeds: [
            baseEmbed(card, level, cost).setDescription(
              `Now repeat the sequence of **${length}**!\n\n${progressBar(0, length)}`,
            ),
          ],
          components: [buildButtons(interaction.user.id, card.code, seq, 0, level, false)],
        })
        .catch(() => {});
    }, showMs);
  },

  async onButton(interaction: ButtonInteraction, parts: string[]) {
    const [userId, code, seq, idxStr, levelStr, letter] = parts;
    if (interaction.user.id !== userId) {
      await interaction.reply({ content: "This isn't your training session.", flags: MessageFlags.Ephemeral });
      return;
    }
    const idx = Number.parseInt(idxStr, 10);
    const fromLevel = Number.parseInt(levelStr, 10);
    const embed = EmbedBuilder.from(interaction.message.embeds[0]);

    if (seq[idx] !== letter) {
      await interaction.update({
        embeds: [
          embed
            .setColor(0xe74c3c)
            .setDescription(
              `❌ Wrong! The sequence was ${seq.split('').map((l) => PALETTE[l]).join(' ')}.\n` +
                `The training fee is spent — try again with /train.`,
            ),
        ],
        components: [],
      });
      return;
    }

    const next = idx + 1;
    if (next < seq.length) {
      await interaction.update({
        embeds: [embed.setDescription(`Now repeat the sequence of **${seq.length}**!\n\n${progressBar(next, seq.length)}`)],
        components: [buildButtons(userId, code, seq, next, fromLevel, false)],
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
              ? `${progressBar(seq.length, seq.length)}\n\n🎉 Perfect memory! The card reached **Lv${fromLevel + 1}** — its attacks hit harder now.`
              : 'Completed — but this session was stale (the card already changed). No level gained.',
          ),
      ],
      components: [],
    });
  },
};
