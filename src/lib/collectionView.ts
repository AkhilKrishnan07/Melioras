import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  EmbedBuilder,
  ModalBuilder,
  ModalSubmitInteraction,
  StringSelectMenuBuilder,
  StringSelectMenuInteraction,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { conditionInfo } from './condition';
import { GAME } from './constants';
import { prisma } from './db';
import { rarityEmoji } from './emojis';
import {
  CardFilter,
  cardOrderBy,
  cardWhere,
  DEFAULT_FILTER,
  decodeFilter,
  describeFilter,
  encodeFilter,
  sanitizeQuery,
} from './listFilter';
import { RARITIES } from './rarity';

// Pagination AND filtering are stateless: `col:<targetUserId>:<page>:<enc>`
// in the customId carries everything needed, so views work after restarts
// and across shards. Old two-part `col:<id>:<page>` ids (pre-filter messages
// still live in channels) decode as the default filter.
//
// customId grammar (all under the `col`/`colm` namespaces):
//   col:<targetId>:<page>:<enc>   prev/next page buttons
//   col:<targetId>:q:<enc>        open the search modal
//   col:<targetId>:x:<enc>        clear all filters
//   col:<targetId>:m:r:<enc>      rarity multi-select
//   col:<targetId>:m:s:<enc>      sort single-select
//   col:<targetId>:m:t:<enc>      toggles multi-select (morph/dyed/framed/sandbox)
//   colm:<targetId>:<enc>         search modal submit
// <enc> is the compact filter encoding from lib/listFilter.ts (may be '').

// Reserve room for the customId prefix so `col:<snowflake>:<page>:<enc>`
// always stays under Discord's 100-char limit even for a 20-digit snowflake
// and a 6-digit page number.
const ENC_BUDGET = 66;

const SORT_OPTIONS: { value: string; label: string }[] = [
  { value: 'dd', label: 'Newest first' },
  { value: 'da', label: 'Oldest first' },
  { value: 'rd', label: 'Rarity ↓ (UR → C)' },
  { value: 'ra', label: 'Rarity ↑ (C → UR)' },
  { value: 'ld', label: 'Level ↓' },
  { value: 'la', label: 'Level ↑' },
  { value: 'pd', label: 'Print # ↓' },
  { value: 'pa', label: 'Print # ↑' },
  { value: 'na', label: 'Name A → Z' },
  { value: 'nd', label: 'Name Z → A' },
];

const SORT_VALUE: Record<CardFilter['sort'], string> = { date: 'd', rarity: 'r', level: 'l', print: 'p', name: 'n' };
const SORT_FROM_VALUE: Record<string, CardFilter['sort']> = { d: 'date', r: 'rarity', l: 'level', p: 'print', n: 'name' };

const TOGGLE_OPTIONS: { value: keyof CardFilter & ('morph' | 'dyed' | 'framed' | 'sandbox'); label: string; emoji: string }[] = [
  { value: 'morph', label: 'Morphed', emoji: '🌈' },
  { value: 'dyed', label: 'Dyed', emoji: '🎨' },
  { value: 'framed', label: 'Framed', emoji: '🖼️' },
  { value: 'sandbox', label: 'Sandboxed', emoji: '🧪' },
];

export async function buildCollectionPage(
  targetId: string,
  targetName: string,
  page: number,
  filter: CardFilter = DEFAULT_FILTER,
) {
  const pageSize = GAME.collectionPageSize;
  const where = cardWhere(targetId, filter);
  const total = await prisma.card.count({ where });
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const clampedPage = Math.min(Math.max(page, 0), totalPages - 1);

  const cards = await prisma.card.findMany({
    where,
    include: { definition: true },
    orderBy: cardOrderBy(filter),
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

  const filterDesc = describeFilter(filter);
  const enc = encodeFilter(filter, ENC_BUDGET);
  const emptyText = filterDesc
    ? '*No cards match these filters — ✖ clears them.*'
    : '*No cards yet. Grab some drops or use /pull!*';

  const embed = new EmbedBuilder()
    .setTitle(`🎴 ${targetName}'s Collection`)
    .setDescription(lines.length > 0 ? lines.join('\n') : emptyText)
    .setColor(0x5865f2)
    .setFooter({
      text: `Page ${clampedPage + 1}/${totalPages} · ${total} card${total === 1 ? '' : 's'}${filterDesc ? ` · ${filterDesc}` : ''}`,
    });

  const nav = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`col:${targetId}:${clampedPage - 1}:${enc}`)
      .setLabel('◀')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(clampedPage === 0),
    new ButtonBuilder()
      .setCustomId(`col:${targetId}:pg:${enc}`)
      .setLabel(`${clampedPage + 1}/${totalPages}`)
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(true),
    new ButtonBuilder()
      .setCustomId(`col:${targetId}:${clampedPage + 1}:${enc}`)
      .setLabel('▶')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(clampedPage >= totalPages - 1),
    new ButtonBuilder().setCustomId(`col:${targetId}:q:${enc}`).setLabel('🔍').setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`col:${targetId}:x:${enc}`)
      .setLabel('✖')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(enc === ''),
  );

  const raritySelect = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`col:${targetId}:m:r:${enc}`)
      .setPlaceholder('Filter by rarity')
      .setMinValues(0)
      .setMaxValues(Object.keys(RARITIES).length)
      .addOptions(
        Object.values(RARITIES).map((info) => ({
          value: info.key,
          label: info.short,
          description: info.label,
          default: filter.rarity?.includes(info.key) ?? false,
        })),
      ),
  );

  const sortValue = `${SORT_VALUE[filter.sort]}${filter.dir === 'asc' ? 'a' : 'd'}`;
  const sortSelect = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`col:${targetId}:m:s:${enc}`)
      .setPlaceholder('Sort')
      .addOptions(SORT_OPTIONS.map((o) => ({ ...o, default: o.value === sortValue }))),
  );

  const toggleSelect = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`col:${targetId}:m:t:${enc}`)
      .setPlaceholder('Only show…')
      .setMinValues(0)
      .setMaxValues(TOGGLE_OPTIONS.length)
      .addOptions(TOGGLE_OPTIONS.map((o) => ({ ...o, default: filter[o.value] === true }))),
  );

  return { embeds: [embed], components: [nav, raritySelect, sortSelect, toggleSelect] };
}

async function updateWithView(
  interaction: ButtonInteraction | StringSelectMenuInteraction | ModalSubmitInteraction,
  targetId: string,
  page: number,
  filter: CardFilter,
): Promise<void> {
  const targetUser = await interaction.client.users.fetch(targetId).catch(() => null);
  const view = await buildCollectionPage(targetId, targetUser?.username ?? 'Unknown', page, filter);
  if (interaction.isModalSubmit()) {
    if (interaction.isFromMessage()) await interaction.update(view);
    else await interaction.reply(view);
    return;
  }
  await interaction.update(view);
}

export async function handleCollectionButton(interaction: ButtonInteraction, parts: string[]): Promise<void> {
  const [targetId, action, enc] = parts;
  const filter = decodeFilter(enc);

  if (action === 'q') {
    // Search modal — carries the current filter so the query merges into it
    const modal = new ModalBuilder()
      .setCustomId(`colm:${targetId}:${enc ?? ''}`)
      .setTitle('Search collection')
      .addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId('q')
            .setLabel('Name or series contains')
            .setPlaceholder('e.g. Rem, or a series name')
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
            .setMaxLength(20)
            .setValue(filter.q ?? ''),
        ),
      );
    await interaction.showModal(modal);
    return;
  }

  if (action === 'x') {
    await updateWithView(interaction, targetId, 0, DEFAULT_FILTER);
    return;
  }

  // Plain pagination (also covers legacy two-part `col:<id>:<page>` ids,
  // where enc is undefined and decodes as the default filter).
  const page = Number.parseInt(action, 10) || 0;
  await updateWithView(interaction, targetId, page, filter);
}

/** Routes `col:<targetId>:m:<field>:<enc>` select menus (rarity/sort/toggles). */
export async function handleCollectionSelect(interaction: StringSelectMenuInteraction, parts: string[]): Promise<void> {
  const [targetId, marker, field, enc] = parts;
  if (marker !== 'm') return;
  const filter = decodeFilter(enc);

  if (field === 'r') {
    filter.rarity = interaction.values.length > 0 ? interaction.values : undefined;
  } else if (field === 's') {
    const v = interaction.values[0] ?? '';
    const sort = SORT_FROM_VALUE[v[0]];
    if (sort) {
      filter.sort = sort;
      filter.dir = v[1] === 'a' ? 'asc' : 'desc';
    }
  } else if (field === 't') {
    for (const opt of TOGGLE_OPTIONS) filter[opt.value] = interaction.values.includes(opt.value) ? true : undefined;
  }

  await updateWithView(interaction, targetId, 0, filter);
}

/** Handles the `colm:<targetId>:<enc>` search modal submit. */
export async function handleCollectionModal(interaction: ModalSubmitInteraction): Promise<void> {
  const [, targetId, enc] = interaction.customId.split(':');
  const filter = decodeFilter(enc);
  const q = sanitizeQuery(interaction.fields.getTextInputValue('q') ?? '');
  filter.q = q || undefined;
  await updateWithView(interaction, targetId, 0, filter);
}
