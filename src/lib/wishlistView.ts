import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuInteraction,
} from 'discord.js';
import { GAME } from './constants';
import { prisma } from './db';
import {
  CHAR_TO_RARITY,
  packPairs,
  packSet,
  parsePairs,
  RARITY_ORDER,
  RARITY_TO_CHAR,
  unpackSet,
} from './listFilter';
import { RARITIES, rarityInfo } from './rarity';

// Stateless rarity+sort filtering for `/wishlist view`, mirroring the
// collection view's select-menu UX. Wishlists are small (≤ GAME.wishlistMax),
// so filtering/sorting is done in memory after one fetch.
//
// customId grammar (the `wl` namespace, select menus only):
//   wl:<targetId>:m:r:<enc>   rarity multi-select
//   wl:<targetId>:m:s:<enc>   sort single-select
//   wl:<targetId>:x:<enc>     clear filters (button)
// <enc> uses the shared pair-packing from lib/listFilter.ts (may be '').

export interface WishFilter {
  rarity?: string[];
  sort: 'rarity' | 'name' | 'date';
  dir: 'asc' | 'desc';
}

export const DEFAULT_WISH_FILTER: WishFilter = { sort: 'date', dir: 'desc' };

const SORT_TO_CHAR: Record<WishFilter['sort'], string> = { rarity: 'r', name: 'n', date: 'd' };
const CHAR_TO_SORT: Record<string, WishFilter['sort']> = { r: 'rarity', n: 'name', d: 'date' };

const SORT_OPTIONS: { value: string; label: string }[] = [
  { value: 'dd', label: 'Newest first' },
  { value: 'da', label: 'Oldest first' },
  { value: 'rd', label: 'Rarity ↓ (UR → C)' },
  { value: 'ra', label: 'Rarity ↑ (C → UR)' },
  { value: 'na', label: 'Name A → Z' },
  { value: 'nd', label: 'Name Z → A' },
];

export function encodeWishFilter(f: WishFilter): string {
  const pairs: [string, string | true][] = [];
  const rarity = packSet(f.rarity, RARITY_TO_CHAR, RARITY_ORDER);
  if (rarity) pairs.push(['r', rarity]);
  if (f.sort !== DEFAULT_WISH_FILTER.sort || f.dir !== DEFAULT_WISH_FILTER.dir) {
    pairs.push(['s', `${SORT_TO_CHAR[f.sort]}${f.dir === 'asc' ? 'a' : 'd'}`]);
  }
  return packPairs(pairs);
}

export function decodeWishFilter(s: string | undefined): WishFilter {
  const f: WishFilter = { ...DEFAULT_WISH_FILTER };
  if (!s) return f;
  for (const [key, value] of parsePairs(s)) {
    if (key === 'r' && typeof value === 'string') f.rarity = unpackSet(value, CHAR_TO_RARITY, RARITY_ORDER);
    else if (key === 's' && typeof value === 'string' && value.length === 2) {
      const sort = CHAR_TO_SORT[value[0]];
      if (sort) {
        f.sort = sort;
        f.dir = value[1] === 'a' ? 'asc' : 'desc';
      }
    }
  }
  return f;
}

export async function buildWishlistPage(targetId: string, targetName: string, filter: WishFilter = DEFAULT_WISH_FILTER) {
  const entries = await prisma.wishlist.findMany({
    where: { userId: targetId },
    include: { definition: true },
    orderBy: { createdAt: 'asc' },
  });

  // In-memory filter + sort (small lists — no DB gymnastics needed)
  const raritySet = filter.rarity && filter.rarity.length > 0 ? new Set(filter.rarity) : null;
  const shown = entries.filter((e) => !raritySet || raritySet.has(e.definition.rarity));
  const factor = filter.dir === 'asc' ? 1 : -1;
  shown.sort((a, b) => {
    if (filter.sort === 'name') return factor * a.definition.name.localeCompare(b.definition.name);
    if (filter.sort === 'rarity') {
      return factor * (RARITY_ORDER.indexOf(a.definition.rarity) - RARITY_ORDER.indexOf(b.definition.rarity));
    }
    return factor * (a.createdAt.getTime() - b.createdAt.getTime());
  });

  const enc = encodeWishFilter(filter);
  const active = enc !== '';
  const lines = shown.map(
    (e) => `${rarityInfo(e.definition.rarity).emoji} **${e.definition.name}** · ${e.definition.series}`,
  );
  const emptyText = active
    ? '*No wishlisted characters match these filters — ✖ clears them.*'
    : '*Nothing wishlisted yet. Use /wishlist add!*';

  const embed = new EmbedBuilder()
    .setTitle(`🔔 ${targetName}'s Wishlist`)
    .setColor(0xe91e63)
    .setDescription(lines.length > 0 ? lines.join('\n') : emptyText)
    .setFooter({ text: `${entries.length}/${GAME.wishlistMax} slots used${active ? ` · ${shown.length} shown` : ''}` });

  const clearRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`wl:${targetId}:x:${enc}`)
      .setLabel('✖ Clear filters')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(!active),
  );

  const raritySelect = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`wl:${targetId}:m:r:${enc}`)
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

  const sortValue = `${SORT_TO_CHAR[filter.sort]}${filter.dir === 'asc' ? 'a' : 'd'}`;
  const sortSelect = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`wl:${targetId}:m:s:${enc}`)
      .setPlaceholder('Sort')
      .addOptions(SORT_OPTIONS.map((o) => ({ ...o, default: o.value === sortValue }))),
  );

  return { embeds: [embed], components: [clearRow, raritySelect, sortSelect] };
}

async function updateWishlistView(
  interaction: ButtonInteraction | StringSelectMenuInteraction,
  targetId: string,
  filter: WishFilter,
): Promise<void> {
  const targetUser = await interaction.client.users.fetch(targetId).catch(() => null);
  const view = await buildWishlistPage(targetId, targetUser?.username ?? 'Unknown', filter);
  await interaction.update(view);
}

export async function handleWishlistButton(interaction: ButtonInteraction, parts: string[]): Promise<void> {
  const [targetId, action] = parts;
  if (action === 'x') await updateWishlistView(interaction, targetId, DEFAULT_WISH_FILTER);
}

export async function handleWishlistSelect(interaction: StringSelectMenuInteraction, parts: string[]): Promise<void> {
  const [targetId, marker, field, enc] = parts;
  if (marker !== 'm') return;
  const filter = decodeWishFilter(enc);
  if (field === 'r') {
    filter.rarity = interaction.values.length > 0 ? interaction.values : undefined;
  } else if (field === 's') {
    const v = interaction.values[0] ?? '';
    const sort = CHAR_TO_SORT[v[0]];
    if (sort) {
      filter.sort = sort;
      filter.dir = v[1] === 'a' ? 'asc' : 'desc';
    }
  }
  await updateWishlistView(interaction, targetId, filter);
}
