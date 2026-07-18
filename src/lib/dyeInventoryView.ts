import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuInteraction,
} from 'discord.js';
import { GAME } from './constants';
import { prisma } from './db';
import { ALL_DYE_PATTERNS, dyeLabel } from './dyeGen';
import { renderDyeSwatchGrid, SwatchInput } from './dyeSwatch';
import {
  decodeDyeFilter,
  DEFAULT_DYE_FILTER,
  describeDyeFilter,
  DyeFilter,
  dyeOrderBy,
  dyeWhere,
  encodeDyeFilter,
} from './listFilter';

// Stateless paginated dye inventory, mirroring the collection view.
//
// customId grammar (the `dyi` namespace — buttons AND select menus):
//   dyi:<userId>:<page>:<enc>    prev/next page buttons
//   dyi:<userId>:m:p:<enc>       pattern multi-select
//   dyi:<userId>:m:y:<enc>       mystic-only toggle select
//   dyi:<userId>:m:s:<enc>       sort select
// <enc> is the compact DyeFilter encoding from lib/listFilter.ts (may be '').

const PAGE_SIZE = GAME.collectionPageSize;

const PATTERN_OPTIONS = ALL_DYE_PATTERNS;

const SORT_OPTIONS: { value: string; label: string }[] = [
  { value: 'dd', label: 'Newest first' },
  { value: 'da', label: 'Oldest first' },
  { value: 'na', label: 'Name A → Z' },
  { value: 'nd', label: 'Name Z → A' },
];

export async function buildDyeInventoryPage(userId: string, username: string, page: number, filter: DyeFilter) {
  const where = dyeWhere(userId, filter);
  const total = await prisma.dye.count({ where });
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const clampedPage = Math.min(Math.max(page, 0), totalPages - 1);

  const dyes = await prisma.dye.findMany({
    where,
    orderBy: dyeOrderBy(filter),
    skip: clampedPage * PAGE_SIZE,
    take: PAGE_SIZE,
    include: { card: { select: { code: true } } },
  });

  const lines = dyes.map((d) => {
    const status = d.card ? `applied to \`${d.card.code}\`` : 'free';
    return `${d.mystic ? '✦' : '•'} \`#${d.id}\` **${dyeLabel(d)}** — ${d.pattern} \`${d.color}\` · ${status}`;
  });

  const filterDesc = describeDyeFilter(filter);
  const enc = encodeDyeFilter(filter);

  const embed = new EmbedBuilder()
    .setTitle(`🎨 ${username}'s Dyes`)
    .setColor(0xe91e63)
    .setDescription(
      lines.length > 0
        ? lines.join('\n')
        : filterDesc
          ? '*No dyes match these filters.*'
          : '*No dyes yet. Roll one with `/dye buy`!*',
    )
    .setFooter({
      text: `Page ${clampedPage + 1}/${totalPages} · ${total} dye${total === 1 ? '' : 's'}${filterDesc ? ` · ${filterDesc}` : ''} · apply with /dye apply`,
    });

  const files: AttachmentBuilder[] = [];
  if (dyes.length > 0) {
    const swatches: SwatchInput[] = dyes.map((d) => ({
      color: d.color,
      pattern: d.pattern,
      mystic: d.mystic,
      name: d.name,
      id: d.id,
    }));
    files.push(new AttachmentBuilder(await renderDyeSwatchGrid(swatches), { name: 'dyes.png' }));
    embed.setImage('attachment://dyes.png');
  }

  const nav = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`dyi:${userId}:${clampedPage - 1}:${enc}`)
      .setLabel('◀')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(clampedPage === 0),
    new ButtonBuilder()
      .setCustomId(`dyi:${userId}:pg:${enc}`)
      .setLabel(`${clampedPage + 1}/${totalPages}`)
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(true),
    new ButtonBuilder()
      .setCustomId(`dyi:${userId}:${clampedPage + 1}:${enc}`)
      .setLabel('▶')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(clampedPage >= totalPages - 1),
  );

  const patternSelect = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`dyi:${userId}:m:p:${enc}`)
      .setPlaceholder('Filter by pattern')
      .setMinValues(0)
      .setMaxValues(PATTERN_OPTIONS.length)
      .addOptions(
        PATTERN_OPTIONS.map((p) => ({
          value: p,
          label: p[0].toUpperCase() + p.slice(1),
          default: filter.patterns?.includes(p) ?? false,
        })),
      ),
  );

  const mysticSelect = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`dyi:${userId}:m:y:${enc}`)
      .setPlaceholder('Mystic filter')
      .setMinValues(0)
      .setMaxValues(1)
      .addOptions([{ value: 'mystic', label: 'Mystic only', emoji: '✦', default: filter.mystic === true }]),
  );

  const sortValue = `${filter.sort === 'name' ? 'n' : 'd'}${filter.dir === 'asc' ? 'a' : 'd'}`;
  const sortSelect = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`dyi:${userId}:m:s:${enc}`)
      .setPlaceholder('Sort')
      .addOptions(SORT_OPTIONS.map((o) => ({ ...o, default: o.value === sortValue }))),
  );

  return { embeds: [embed], files, components: [nav, patternSelect, mysticSelect, sortSelect] };
}

async function updateWithView(
  interaction: ButtonInteraction | StringSelectMenuInteraction,
  userId: string,
  page: number,
  filter: DyeFilter,
): Promise<void> {
  const user = await interaction.client.users.fetch(userId).catch(() => null);
  const view = await buildDyeInventoryPage(userId, user?.username ?? 'Unknown', page, filter);
  // attachments: [] clears a previous page's image when the new page has none
  await interaction.update({ ...view, attachments: [] });
}

export async function handleDyeInventoryButton(interaction: ButtonInteraction, parts: string[]): Promise<void> {
  const [userId, pageStr, enc] = parts;
  const page = Number.parseInt(pageStr, 10) || 0;
  await updateWithView(interaction, userId, page, decodeDyeFilter(enc));
}

/** Routes `dyi:<userId>:m:<field>:<enc>` select menus (pattern/mystic/sort). */
export async function handleDyeInventorySelect(interaction: StringSelectMenuInteraction, parts: string[]): Promise<void> {
  const [userId, marker, field, enc] = parts;
  if (marker !== 'm') return;
  const filter = decodeDyeFilter(enc);

  if (field === 'p') {
    filter.patterns = interaction.values.length > 0 ? interaction.values : undefined;
  } else if (field === 'y') {
    filter.mystic = interaction.values.includes('mystic') ? true : undefined;
  } else if (field === 's') {
    const v = interaction.values[0] ?? '';
    filter.sort = v[0] === 'n' ? 'name' : 'date';
    filter.dir = v[1] === 'a' ? 'asc' : 'desc';
  }

  await updateWithView(interaction, userId, 0, filter);
}

export { DEFAULT_DYE_FILTER };
