import { ActionRowBuilder, ButtonBuilder, ButtonInteraction, ButtonStyle, EmbedBuilder, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { GAME } from '../lib/constants';
import { prisma } from '../lib/db';
import {
  browseListings,
  BrowseFilters,
  buyListing,
  cancelListing,
  createListing,
  marketCurrencyLabel,
  MarketCurrency,
  userListings,
} from '../lib/market';
import { rarityInfo } from '../lib/rarity';
import type { Command } from './types';

// Browse pagination rides in a stateless customId: mk:<page>:<rarity|->:<currency|->:<max|->
const NONE = '-';
function packFilters(page: number, f: BrowseFilters): string {
  return `mk:${page}:${f.rarity ?? NONE}:${f.currency ?? NONE}:${f.maxPrice ?? NONE}`;
}
function unpackFilters(parts: string[]): { page: number; filters: BrowseFilters } {
  const [page, rarity, currency, max] = parts;
  const filters: BrowseFilters = {};
  if (rarity && rarity !== NONE) filters.rarity = rarity;
  if (currency && currency !== NONE) filters.currency = currency as MarketCurrency;
  if (max && max !== NONE) filters.maxPrice = Number.parseInt(max, 10);
  return { page: Math.max(1, Number.parseInt(page, 10) || 1), filters };
}

async function renderBrowse(page: number, filters: BrowseFilters): Promise<{ embed: EmbedBuilder; row?: ActionRowBuilder<ButtonBuilder> }> {
  const { rows, total } = await browseListings(filters, page);
  const totalPages = Math.max(1, Math.ceil(total / GAME.marketBrowsePageSize));

  const filterText = [
    filters.rarity ? rarityInfo(filters.rarity).short : null,
    filters.currency ? marketCurrencyLabel(filters.currency) : null,
    filters.maxPrice !== undefined ? `≤ ${filters.maxPrice.toLocaleString()}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const lines = rows.map((l) => {
    const info = rarityInfo(l.card.definition.rarity);
    const badges = `${l.card.morph ? ' 🌈' : ''}${l.card.dye ? ' 🎨' : ''}`;
    return (
      `${info.short} **${l.card.definition.name}**${badges} · v${l.card.printNumber}\n` +
      `└ **${l.price.toLocaleString()} ${marketCurrencyLabel(l.currency)}** — \`/market buy id:${l.id}\``
    );
  });

  const embed = new EmbedBuilder()
    .setTitle('🏪 Marketplace')
    .setColor(0x4aa3df)
    .setDescription(lines.join('\n\n') || '*No listings match. Try different filters or check back later.*')
    .setFooter({ text: `Page ${page}/${totalPages} · ${total} listing${total === 1 ? '' : 's'}${filterText ? ` · ${filterText}` : ''}` });

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(packFilters(page - 1, filters)).setLabel('◀ Prev').setStyle(ButtonStyle.Secondary).setDisabled(page <= 1),
    new ButtonBuilder().setCustomId(packFilters(page + 1, filters)).setLabel('Next ▶').setStyle(ButtonStyle.Secondary).setDisabled(page >= totalPages),
  );
  return { embed, row: totalPages > 1 ? row : undefined };
}

export async function handleMarketButton(interaction: ButtonInteraction, parts: string[]): Promise<void> {
  const { page, filters } = unpackFilters(parts);
  const { embed, row } = await renderBrowse(page, filters);
  await interaction.update({ embeds: [embed], components: row ? [row] : [] });
}

export const market: Command = {
  data: new SlashCommandBuilder()
    .setName('market')
    .setDescription('Buy and sell cards for a fixed price')
    .addSubcommand((sc) =>
      sc
        .setName('sell')
        .setDescription('List one of your cards for sale')
        .addStringOption((o) => o.setName('card').setDescription('Card code, e.g. K7M2XA').setRequired(true))
        .addIntegerOption((o) => o.setName('price').setDescription('Asking price').setRequired(true).setMinValue(GAME.marketMinPrice))
        .addStringOption((o) =>
          o.setName('currency').setDescription('What to sell for').addChoices(
            { name: GAME.ticketName, value: 'tickets' },
            { name: GAME.dustName, value: 'balance' },
          ),
        ),
    )
    .addSubcommand((sc) =>
      sc
        .setName('browse')
        .setDescription('Browse cards for sale')
        .addStringOption((o) =>
          o.setName('rarity').setDescription('Filter by rarity').addChoices(
            { name: 'Common', value: 'c' },
            { name: 'Rare', value: 'r' },
            { name: 'Super Rare', value: 'sr' },
            { name: 'SSR', value: 'ssr' },
            { name: 'Ultra Rare', value: 'ur' },
          ),
        )
        .addStringOption((o) =>
          o.setName('currency').setDescription('Priced in').addChoices(
            { name: GAME.ticketName, value: 'tickets' },
            { name: GAME.dustName, value: 'balance' },
          ),
        )
        .addIntegerOption((o) => o.setName('max').setDescription('Maximum price').setMinValue(1)),
    )
    .addSubcommand((sc) =>
      sc.setName('buy').setDescription('Buy a listed card by its listing ID').addStringOption((o) => o.setName('id').setDescription('Listing ID').setRequired(true)),
    )
    .addSubcommand((sc) =>
      sc.setName('cancel').setDescription('Delist one of your cards').addStringOption((o) => o.setName('id').setDescription('Listing ID').setRequired(true).setAutocomplete(true)),
    )
    .addSubcommand((sc) => sc.setName('mine').setDescription('Your active listings')),

  async autocomplete(interaction) {
    const query = interaction.options.getFocused().toLowerCase();
    const mine = await userListings(interaction.user.id);
    await interaction.respond(
      mine
        .filter((l) => !query || l.id.includes(query) || l.card.definition.name.toLowerCase().includes(query) || l.card.code.toLowerCase().includes(query))
        .slice(0, 25)
        .map((l) => ({ name: `${l.card.definition.name} (${l.card.code}) — ${l.price.toLocaleString()} ${marketCurrencyLabel(l.currency)}`, value: l.id })),
    );
  },

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    const userId = interaction.user.id;

    if (sub === 'sell') {
      const reply = await createListing(
        userId,
        interaction.options.getString('card', true),
        interaction.options.getInteger('price', true),
        (interaction.options.getString('currency') as MarketCurrency) ?? 'tickets',
      );
      await interaction.reply({ content: reply.message, flags: reply.ok ? undefined : MessageFlags.Ephemeral });
      return;
    }

    if (sub === 'browse') {
      const filters: BrowseFilters = {};
      const rarity = interaction.options.getString('rarity');
      const currency = interaction.options.getString('currency');
      const max = interaction.options.getInteger('max');
      if (rarity) filters.rarity = rarity;
      if (currency) filters.currency = currency as MarketCurrency;
      if (max !== null) filters.maxPrice = max;
      const { embed, row } = await renderBrowse(1, filters);
      await interaction.reply({ embeds: [embed], components: row ? [row] : [] });
      return;
    }

    if (sub === 'buy') {
      const reply = await buyListing(userId, interaction.options.getString('id', true).trim());
      await interaction.reply({ content: reply.message, flags: reply.ok ? undefined : MessageFlags.Ephemeral });
      return;
    }

    if (sub === 'cancel') {
      const reply = await cancelListing(userId, interaction.options.getString('id', true).trim());
      await interaction.reply({ content: reply.message, flags: MessageFlags.Ephemeral });
      return;
    }

    // mine
    const mine = await userListings(userId);
    const embed = new EmbedBuilder()
      .setTitle(`🏷️ ${interaction.user.username}'s Listings`)
      .setColor(0x4aa3df)
      .setDescription(
        mine.length > 0
          ? mine
              .map(
                (l) =>
                  `${rarityInfo(l.card.definition.rarity).short} **${l.card.definition.name}** \`${l.card.code}\` — ` +
                  `${l.price.toLocaleString()} ${marketCurrencyLabel(l.currency)}\n└ id \`${l.id}\` · \`/market cancel id:${l.id}\``,
              )
              .join('\n\n')
          : '*No active listings. Sell one with `/market sell`.*',
      )
      .setFooter({ text: `${mine.length}/${GAME.marketMaxListingsPerUser} listings` });
    await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
  },
};
