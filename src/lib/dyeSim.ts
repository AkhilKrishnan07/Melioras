// Dye simulator: 100 free seeded pulls, sandbox-only, ZERO persistence.
// The whole batch is regenerated from a 32-bit seed carried in the button
// customIds (`dsim:<seed>:<page>` ≈ 18 chars), so browsing is stateless and
// restart/multi-shard safe — same seed always reproduces the same 100 dyes.
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
} from 'discord.js';
import { GAME } from './constants';
import { dyeLabel, generateDye, type GeneratedDye } from './dyeGen';
import { renderDyeSwatchGrid } from './dyeSwatch';
import { mulberry32 } from './render';

export const SIM_COUNT = 100;
export const SIM_PAGE_SIZE = 10;

const SIM_FOOTER = 'Simulation only — nothing was purchased';

export interface SimSummaryPayload {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder>[];
}

export interface SimPagePayload {
  embeds: EmbedBuilder[];
  files: AttachmentBuilder[];
  components: ActionRowBuilder<ButtonBuilder>[];
}

/** Deterministically roll a batch of dyes from a seed — same seed, same batch. */
export function simulateDyes(seed: number, count = SIM_COUNT): GeneratedDye[] {
  const rand = mulberry32(seed);
  return Array.from({ length: count }, () => generateDye(rand));
}

/** Batch overview: pattern spread, mystic luck vs the ~1% expectation, buttons in. */
export function buildSimSummary(seed: number): SimSummaryPayload {
  const dyes = simulateDyes(seed);

  const byPattern = new Map<string, number>();
  for (const d of dyes) byPattern.set(d.pattern, (byPattern.get(d.pattern) ?? 0) + 1);
  const patternLines = [...byPattern.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([pattern, n]) => `• **${pattern}** × ${n}`)
    .join('\n');

  const mystics = dyes.map((d, i) => ({ d, i })).filter(({ d }) => d.mystic);
  const expected = SIM_COUNT * GAME.mysticDyeChance;
  const mysticLines =
    mystics.length > 0
      ? mystics.map(({ d, i }) => `✦ \`#${i + 1}\` **${d.name}** — \`${d.color}\``).join('\n')
      : `*none this batch — the 1-in-${Math.round(1 / GAME.mysticDyeChance)} gods were not with you*`;

  const embed = new EmbedBuilder()
    .setTitle(`🧪 Dye Simulator — ${SIM_COUNT} free rolls`)
    .setColor(0xe91e63)
    .setDescription(
      `Rolled **${SIM_COUNT}** dyes with the real \`/dye buy\` odds (seed \`${seed}\`).\n\n` +
        `**Patterns**\n${patternLines}\n\n` +
        `**Mystics: ${mystics.length}** (expected ~${expected})\n${mysticLines}`,
    )
    .setFooter({ text: SIM_FOOTER });

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`dsim:${seed}:0`).setLabel('Browse dyes').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('dsim:new').setLabel('Simulate again').setStyle(ButtonStyle.Secondary),
  );

  return { embeds: [embed], components: [row] };
}

/** One browse page: 10 dyes as text + a swatch grid image, prev/next/back buttons. */
export async function buildSimPage(seed: number, page: number): Promise<SimPagePayload> {
  const dyes = simulateDyes(seed);
  const totalPages = Math.ceil(dyes.length / SIM_PAGE_SIZE);
  const p = Math.min(Math.max(page, 0), totalPages - 1);
  const start = p * SIM_PAGE_SIZE;
  const slice = dyes.slice(start, start + SIM_PAGE_SIZE);

  const lines = slice
    .map((d, i) => `\`#${start + i + 1}\` ${d.mystic ? '✦' : '•'} **${dyeLabel(d)}** — ${d.pattern} \`${d.color}\``)
    .join('\n');

  // id = batch index keeps identical twin rolls visually distinct in the grid
  const image = await renderDyeSwatchGrid(
    slice.map((d, i) => ({ color: d.color, pattern: d.pattern, mystic: d.mystic, name: d.name, id: start + i })),
    5,
  );

  const embed = new EmbedBuilder()
    .setTitle(`🧪 Simulated dyes — page ${p + 1}/${totalPages}`)
    .setColor(0xe91e63)
    .setDescription(lines)
    .setImage('attachment://dyes.png')
    .setFooter({ text: SIM_FOOTER });

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`dsim:${seed}:${p - 1}`).setLabel('◀ Prev').setStyle(ButtonStyle.Secondary).setDisabled(p === 0),
    new ButtonBuilder().setCustomId(`dsim:${seed}:${p + 1}`).setLabel('Next ▶').setStyle(ButtonStyle.Secondary).setDisabled(p >= totalPages - 1),
    new ButtonBuilder().setCustomId(`dsim:${seed}:s`).setLabel('Summary').setStyle(ButtonStyle.Primary),
  );

  return { embeds: [embed], files: [new AttachmentBuilder(image, { name: 'dyes.png' })], components: [row] };
}
