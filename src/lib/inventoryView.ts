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
import { bannerInfo, frameInfo } from './cosmetics';
import { ensureUser, prisma } from './db';
import { appEmoji } from './emojis';
import { packPairs, parsePairs } from './listFilter';

// Stateless filter/sort for the frames section of `/inventory`. Currencies,
// card count, and banners always render; only the frames list responds to the
// filter. Frame counts are small, so filtering/sorting is done in memory.
//
// customId grammar (the `inv` namespace):
//   inv:<targetId>:m:t:<enc>   status select (applied / in inventory)
//   inv:<targetId>:m:y:<enc>   premium-only toggle select
//   inv:<targetId>:m:s:<enc>   sort select
//   inv:<targetId>:x:<enc>     clear filters (button)

export interface InvFilter {
  status?: 'applied' | 'free';
  premium?: boolean;
  sort: 'date' | 'name';
  dir: 'asc' | 'desc';
}

export const DEFAULT_INV_FILTER: InvFilter = { sort: 'date', dir: 'asc' };

const STATUS_TO_CHAR: Record<'applied' | 'free', string> = { applied: 'a', free: 'f' };
const CHAR_TO_STATUS: Record<string, 'applied' | 'free'> = { a: 'applied', f: 'free' };
const SORT_TO_CHAR: Record<InvFilter['sort'], string> = { date: 'd', name: 'n' };
const CHAR_TO_SORT: Record<string, InvFilter['sort']> = { d: 'date', n: 'name' };

const STATUS_OPTIONS = [
  { value: 'applied', label: 'Applied to a card', emoji: '🖼️' },
  { value: 'free', label: 'In inventory', emoji: '📦' },
];
const SORT_OPTIONS: { value: string; label: string }[] = [
  { value: 'da', label: 'Oldest first' },
  { value: 'dd', label: 'Newest first' },
  { value: 'na', label: 'Name A → Z' },
  { value: 'nd', label: 'Name Z → A' },
];

export function encodeInvFilter(f: InvFilter): string {
  const pairs: [string, string | true][] = [];
  if (f.status) pairs.push(['t', STATUS_TO_CHAR[f.status]]);
  if (f.premium) pairs.push(['y', true]);
  if (f.sort !== DEFAULT_INV_FILTER.sort || f.dir !== DEFAULT_INV_FILTER.dir) {
    pairs.push(['s', `${SORT_TO_CHAR[f.sort]}${f.dir === 'asc' ? 'a' : 'd'}`]);
  }
  return packPairs(pairs);
}

export function decodeInvFilter(s: string | undefined): InvFilter {
  const f: InvFilter = { ...DEFAULT_INV_FILTER };
  if (!s) return f;
  for (const [key, value] of parsePairs(s)) {
    if (key === 't' && typeof value === 'string') f.status = CHAR_TO_STATUS[value];
    else if (key === 'y' && value === true) f.premium = true;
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

export async function buildInventoryPage(targetId: string, targetName: string, filter: InvFilter = DEFAULT_INV_FILTER) {
  const user = await ensureUser(targetId);
  const [cardCount, frames, banners] = await Promise.all([
    prisma.card.count({ where: { ownerId: targetId } }),
    prisma.userFrame.findMany({
      where: { userId: targetId },
      include: { card: { include: { definition: true } } },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.userBanner.findMany({ where: { userId: targetId }, orderBy: { createdAt: 'asc' } }),
  ]);

  // In-memory filter + sort of the frames list
  const shownFrames = frames
    .filter((item) => {
      if (filter.status === 'applied' && !item.card) return false;
      if (filter.status === 'free' && item.card) return false;
      if (filter.premium && !frameInfo(item.frameSlug)?.premium) return false;
      return true;
    })
    .sort((a, b) => {
      const factor = filter.dir === 'asc' ? 1 : -1;
      if (filter.sort === 'name') {
        const an = frameInfo(a.frameSlug)?.name ?? a.frameSlug;
        const bn = frameInfo(b.frameSlug)?.name ?? b.frameSlug;
        return factor * an.localeCompare(bn);
      }
      return factor * (a.createdAt.getTime() - b.createdAt.getTime());
    });

  const frameLines = shownFrames.map((item) => {
    const def = frameInfo(item.frameSlug);
    const name = `${def?.name ?? item.frameSlug}${def?.premium ? ' ⭐' : ''}`;
    return item.card
      ? `🖼️ **${name}** — on **${item.card.definition.name}** \`${item.card.code}\``
      : `🖼️ **${name}** — *in inventory*`;
  });

  const enc = encodeInvFilter(filter);
  const active = enc !== '';
  const frameEmpty = active ? '*No frames match these filters — ✖ clears them.*' : '*None yet — browse /shop frames!*';

  const embed = new EmbedBuilder()
    .setTitle(`🎒 ${targetName}'s Inventory`)
    .setColor(0x5865f2)
    .addFields(
      { name: GAME.ticketName, value: `${appEmoji('ticket')} ${user.tickets.toLocaleString()}`, inline: true },
      { name: GAME.dustName, value: `${appEmoji('stardust')} ${user.balance.toLocaleString()}`, inline: true },
      { name: GAME.gemName, value: `${appEmoji('gem')} ${user.gems.toLocaleString()}`, inline: true },
      { name: 'Cards', value: `🎴 ${cardCount.toLocaleString()} — see /collection`, inline: false },
      {
        name: `Frames (${active ? `${shownFrames.length}/${frames.length}` : frames.length})`,
        value: frameLines.length > 0 ? frameLines.join('\n') : frameEmpty,
        inline: false,
      },
      {
        name: `Banners (${banners.length})`,
        value:
          banners.length > 0
            ? banners
                .map((b) => {
                  const def = bannerInfo(b.bannerSlug);
                  const equipped = user.bannerSlug === b.bannerSlug ? ' ✅ *equipped*' : '';
                  return `🏞️ **${def?.name ?? b.bannerSlug}**${equipped}`;
                })
                .join('\n')
            : '*None yet — browse /shop banners!*',
        inline: false,
      },
    );

  const clearRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`inv:${targetId}:x:${enc}`)
      .setLabel('✖ Clear frame filters')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(!active),
  );

  const statusSelect = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`inv:${targetId}:m:t:${enc}`)
      .setPlaceholder('Frames: status')
      .setMinValues(0)
      .setMaxValues(1)
      .addOptions(STATUS_OPTIONS.map((o) => ({ ...o, default: filter.status === o.value }))),
  );

  const premiumSelect = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`inv:${targetId}:m:y:${enc}`)
      .setPlaceholder('Frames: premium only?')
      .setMinValues(0)
      .setMaxValues(1)
      .addOptions([{ value: 'premium', label: '⭐ Premium frames only', default: filter.premium === true }]),
  );

  const sortValue = `${SORT_TO_CHAR[filter.sort]}${filter.dir === 'asc' ? 'a' : 'd'}`;
  const sortSelect = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`inv:${targetId}:m:s:${enc}`)
      .setPlaceholder('Frames: sort')
      .addOptions(SORT_OPTIONS.map((o) => ({ ...o, default: o.value === sortValue }))),
  );

  return { embeds: [embed], components: [clearRow, statusSelect, premiumSelect, sortSelect] };
}

async function updateInventoryView(
  interaction: ButtonInteraction | StringSelectMenuInteraction,
  targetId: string,
  filter: InvFilter,
): Promise<void> {
  const targetUser = await interaction.client.users.fetch(targetId).catch(() => null);
  const view = await buildInventoryPage(targetId, targetUser?.username ?? 'Unknown', filter);
  await interaction.update(view);
}

export async function handleInventoryButton(interaction: ButtonInteraction, parts: string[]): Promise<void> {
  const [targetId, action] = parts;
  if (action === 'x') await updateInventoryView(interaction, targetId, DEFAULT_INV_FILTER);
}

export async function handleInventorySelect(interaction: StringSelectMenuInteraction, parts: string[]): Promise<void> {
  const [targetId, marker, field, enc] = parts;
  if (marker !== 'm') return;
  const filter = decodeInvFilter(enc);
  if (field === 't') {
    filter.status = (interaction.values[0] as 'applied' | 'free' | undefined) ?? undefined;
  } else if (field === 'y') {
    filter.premium = interaction.values.includes('premium') ? true : undefined;
  } else if (field === 's') {
    const v = interaction.values[0] ?? '';
    const sort = CHAR_TO_SORT[v[0]];
    if (sort) {
      filter.sort = sort;
      filter.dir = v[1] === 'a' ? 'asc' : 'desc';
    }
  }
  await updateInventoryView(interaction, targetId, filter);
}
