// Karuta-style character lookup. Aggregates a Character's rarity variants:
// minted / burnt / in-circulation counts, wishlist total, per-rarity card
// render, and a paginated list of the OWNERS of each version. Stateless
// components (customId `lk:<characterId>:<filter>:<page>` for nav, `lk:<id>:f`
// for the rarity select) so it survives restarts / multi-shard like the rest.
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
} from 'discord.js';
import { prisma } from './db';
import { RARITIES, rarityInfo } from './rarity';
import { renderCard } from './render';

const PAGE = 10;
const LADDER = Object.keys(RARITIES); // c → r → sr → ssr → ur

export interface LookupMessage {
  embeds: EmbedBuilder[];
  files: AttachmentBuilder[];
  components: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[];
}

/** Markdown source-links line, or '' when the character has neither link. */
export function sourceLinksLine(sourceUrl: string | null, seriesUrl: string | null): string {
  const parts: string[] = [];
  if (sourceUrl) parts.push(`[Character bio](${sourceUrl})`);
  if (seriesUrl) parts.push(`[Series](${seriesUrl})`);
  return parts.join(' · ');
}

/** Resolve a free-text query (name or slug) to the best-matching Character id. */
export async function resolveCharacter(query: string): Promise<{ id: number; others: number } | null> {
  const q = query.trim();
  if (!q) return null;
  const slug = q.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const matches = await prisma.character.findMany({
    where: { OR: [{ slug }, { name: { contains: q } }] },
    take: 25,
  });
  if (matches.length === 0) return null;
  const lower = q.toLowerCase();
  const best =
    matches.find((m) => m.slug === slug) ??
    matches.find((m) => m.name.toLowerCase() === lower) ??
    matches[0];
  return { id: best.id, others: matches.length - 1 };
}

export async function buildLookup(characterId: number, filter = 'all', page = 0, otherMatches = 0): Promise<LookupMessage | null> {
  const character = await prisma.character.findUnique({ where: { id: characterId }, include: { definitions: true } });
  if (!character) return null;

  const defs = character.definitions.slice().sort((a, b) => LADDER.indexOf(a.rarity) - LADDER.indexOf(b.rarity));
  const liveCounts = await Promise.all(defs.map((d) => prisma.card.count({ where: { definitionId: d.id, sandboxed: false } })));
  const wishTotal = defs.length ? await prisma.wishlist.count({ where: { definitionId: { in: defs.map((d) => d.id) } } }) : 0;

  // Which variant drives the shown card art + owners list.
  const selectedDef = filter !== 'all' ? defs.find((d) => d.rarity === filter) ?? null : null;
  const showcase = selectedDef ?? [...defs].reverse()[0] ?? null; // highest rarity present when "All"

  // Owners of each version (paginated).
  const defIds = selectedDef ? [selectedDef.id] : defs.map((d) => d.id);
  const totalOwners = defIds.length ? await prisma.card.count({ where: { definitionId: { in: defIds }, sandboxed: false } }) : 0;
  const pages = Math.max(1, Math.ceil(totalOwners / PAGE));
  const cur = Math.min(Math.max(0, page), pages - 1);
  const cards = defIds.length
    ? await prisma.card.findMany({
        where: { definitionId: { in: defIds }, sandboxed: false },
        orderBy: [{ definitionId: 'asc' }, { printNumber: 'asc' }],
        skip: cur * PAGE,
        take: PAGE,
        include: { definition: true },
      })
    : [];

  const info = rarityInfo(showcase?.rarity ?? defs[0]?.rarity ?? 'c');
  const links = sourceLinksLine(character.sourceUrl, character.seriesUrl);

  // Per-rarity stat lines: minted (totalPrints) / burnt / live.
  const variantLines = defs.length
    ? defs
        .map((d, i) => {
          const ri = rarityInfo(d.rarity);
          const mark = d.rarity === (selectedDef?.rarity ?? '') ? ' ◀' : '';
          return `${ri.emoji} **${ri.short}** — 🖨️ ${d.totalPrints} minted · 🔥 ${d.burnedCount} burnt · 🎴 ${liveCounts[i]} live${mark}`;
        })
        .join('\n')
    : '*No card variants yet.*';

  const ownerLines = cards.length
    ? cards
        .map((c) => `\`v${c.printNumber}\` ${rarityInfo(c.definition.rarity).short} — ${c.ownerId ? `<@${c.ownerId}>` : '*unowned*'} \`${c.code}\``)
        .join('\n')
    : '*No copies in circulation.*';

  const embed = new EmbedBuilder()
    .setTitle(`${info.emoji} ${character.name}`)
    .setDescription(`**${character.series}**${links ? `\n${links}` : ''}`)
    .addFields(
      { name: 'Rarities', value: variantLines },
      { name: '💜 Wishlists', value: String(wishTotal), inline: true },
      { name: 'Variants', value: String(defs.length), inline: true },
      {
        name: `👥 Owners${selectedDef ? ` · ${rarityInfo(selectedDef.rarity).short}` : ' · all'} (${totalOwners})`,
        value: `${ownerLines}\n-# Page ${cur + 1}/${pages}`,
      },
    )
    .setColor(info.color);
  if (otherMatches > 0) embed.setFooter({ text: `+${otherMatches} other character${otherMatches === 1 ? '' : 's'} matched — refine the name for a different one.` });

  const files: AttachmentBuilder[] = [];
  if (showcase) {
    const png = await renderCard({ slug: showcase.slug, name: showcase.name, series: showcase.series, rarity: showcase.rarity, printNumber: 1, condition: 'mint' });
    files.push(new AttachmentBuilder(png, { name: 'lookup.png' }));
    embed.setImage('attachment://lookup.png');
  }

  const components: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[] = [];
  if (defs.length > 1) {
    const select = new StringSelectMenuBuilder()
      .setCustomId(`lk:${character.id}:f`)
      .setPlaceholder('Filter by rarity…')
      .addOptions(
        { label: 'All rarities', value: 'all', default: filter === 'all' },
        ...defs.map((d) => ({ label: rarityInfo(d.rarity).label, value: d.rarity, emoji: rarityInfo(d.rarity).emoji, default: d.rarity === filter })),
      );
    components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select));
  }
  if (pages > 1) {
    components.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(`lk:${character.id}:${filter}:${cur - 1}`).setEmoji('◀').setStyle(ButtonStyle.Secondary).setDisabled(cur === 0),
        new ButtonBuilder().setCustomId(`lk:${character.id}:${filter}:${cur + 1}`).setEmoji('▶').setStyle(ButtonStyle.Secondary).setDisabled(cur >= pages - 1),
      ),
    );
  }

  return { embeds: [embed], files, components };
}
