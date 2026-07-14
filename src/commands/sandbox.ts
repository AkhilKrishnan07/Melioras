import { EmbedBuilder, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { ensureUser, prisma } from '../lib/db';
import { rarityEmoji } from '../lib/emojis';
import { mintCard, randomDefinition } from '../lib/mint';
import { morphLabel } from '../lib/morph';
import { RARITIES, Rarity, rollRarity } from '../lib/rarity';
import { enterSandbox, exitSandbox, isSandbox } from '../lib/sandbox';
import type { Command } from './types';

const MASS_PULL_COUNT = 100;

export const sandbox: Command = {
  data: new SlashCommandBuilder()
    .setName('sandbox')
    .setDescription('Sandbox test mode (admin-flagged testers only)')
    .addSubcommand((sub) =>
      sub.setName('on').setDescription('Enter sandbox: no cooldowns, isolated progress'),
    )
    .addSubcommand((sub) =>
      sub.setName('off').setDescription('Exit sandbox: test gains are wiped, real state restored'),
    )
    .addSubcommand((sub) => sub.setName('status').setDescription('Am I in sandbox mode?'))
    .addSubcommand((sub) =>
      sub
        .setName('pull100')
        .setDescription(`Test the gacha: ${MASS_PULL_COUNT} wishes at once with a rarity summary`),
    ),
  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    const userId = interaction.user.id;
    await ensureUser(userId);

    if (sub === 'on') {
      const result = await enterSandbox(userId);
      if (result === 'not-eligible') {
        await interaction.reply({
          content: '🔒 Sandbox is for flagged testers only — ask a bot admin to enable you.',
          flags: MessageFlags.Ephemeral,
        });
      } else if (result === 'already-active') {
        await interaction.reply({ content: '🧪 You are already in sandbox mode.', flags: MessageFlags.Ephemeral });
      } else {
        await interaction.reply({
          content:
            '🧪 **Sandbox ON.** No cooldowns; everything you gain is isolated and will be wiped on exit. ' +
            'Real cards are read-only, and trades/clans are locked while testing. `/sandbox off` when done!',
          flags: MessageFlags.Ephemeral,
        });
      }
      return;
    }

    if (sub === 'off') {
      const result = await exitSandbox(userId);
      if (result === 'not-active') {
        await interaction.reply({ content: 'You are not in sandbox mode.', flags: MessageFlags.Ephemeral });
      } else {
        await interaction.reply({
          content: `✅ **Sandbox OFF.** Removed ${result.removedCards} sandbox card${result.removedCards === 1 ? '' : 's'} and restored your real wallet, banner, and cooldowns. Nothing transferred.`,
          flags: MessageFlags.Ephemeral,
        });
      }
      return;
    }

    if (sub === 'status') {
      const active = await isSandbox(userId);
      const sandboxCards = active ? await prisma.card.count({ where: { ownerId: userId, sandboxed: true } }) : 0;
      await interaction.reply({
        content: active
          ? `🧪 Sandbox is **ON** — ${sandboxCards} sandbox card${sandboxCards === 1 ? '' : 's'} so far (all wiped on exit).`
          : 'Sandbox is **OFF** — you are playing for real.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    // pull100 — mass gacha test
    if (!(await isSandbox(userId))) {
      await interaction.reply({
        content: '🧪 `/sandbox pull100` only works inside sandbox mode — `/sandbox on` first.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.deferReply();

    const rarityCounts: Record<string, number> = {};
    const morphs: string[] = [];
    const urPulls: string[] = [];
    for (let i = 0; i < MASS_PULL_COUNT; i++) {
      const card = await prisma.$transaction(async (tx) => {
        const def = await randomDefinition(tx, rollRarity());
        if (!def) throw new Error('No card definitions — run `npm run db:seed`.');
        return mintCard(tx, def.id, userId, undefined, true, 'pull');
      });
      rarityCounts[card.definition.rarity] = (rarityCounts[card.definition.rarity] ?? 0) + 1;
      if (card.morph) morphs.push(`**${card.definition.name}** (${morphLabel(card.morph)})`);
      if (card.definition.rarity === 'ur') urPulls.push(`**${card.definition.name}** v${card.printNumber}`);
    }

    const rarityLines = (Object.keys(RARITIES) as Rarity[])
      .map((key) => {
        const count = rarityCounts[key] ?? 0;
        const pct = ((count / MASS_PULL_COUNT) * 100).toFixed(1);
        const bar = '█'.repeat(Math.round((count / MASS_PULL_COUNT) * 25));
        return `${rarityEmoji(key)} **${RARITIES[key].short.padEnd(3)}** ${String(count).padStart(3)} (${pct}%) ${bar}`;
      })
      .join('\n');

    const embed = new EmbedBuilder()
      .setTitle(`🧪 Sandbox Gacha Test — ${MASS_PULL_COUNT} wishes`)
      .setColor(0x9b59b6)
      .setDescription(rarityLines)
      .addFields(
        {
          name: `🔴 UR pulls (${urPulls.length})`,
          value: urPulls.length > 0 ? urPulls.slice(0, 10).join(', ') : '*None — the 1.5% held strong.*',
        },
        {
          name: `🌈 Morphs (${morphs.length})`,
          value: morphs.length > 0 ? morphs.slice(0, 10).join('\n') : '*None this batch (3% chance each).*',
        },
      )
      .setFooter({ text: 'Sandbox pulls never consume real version numbers. All wiped on /sandbox off.' });

    await interaction.editReply({ embeds: [embed] });
  },
};
