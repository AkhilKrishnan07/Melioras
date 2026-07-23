import { AttachmentBuilder, EmbedBuilder, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { normalizeCode } from '../lib/codes';
import { GAME } from '../lib/constants';
import { ensureUser, prisma } from '../lib/db';
import { dyeLabel } from '../lib/dyeGen';
import { applyDye, removeDye } from '../lib/cosmeticsActions';
import { buildDyeInventoryPage, DEFAULT_DYE_FILTER } from '../lib/dyeInventoryView';
import { runDyeBuy } from '../lib/dyeShop';
import { buildSimSummary } from '../lib/dyeSim';
import { rarityInfo } from '../lib/rarity';
import { renderCard } from '../lib/render';
import { isSandbox } from '../lib/sandbox';
import type { Command } from './types';

export const dye: Command = {
  data: new SlashCommandBuilder()
    .setName('dye')
    .setDescription('Karuta-style dyes: roll a random one with gems, then paint a card')
    .addSubcommand((sub) =>
      sub.setName('buy').setDescription(`Roll a random dye for ${GAME.gemName} (1-in-100 mystic!)`),
    )
    .addSubcommand((sub) =>
      sub
        .setName('apply')
        .setDescription('Paint one of your dyes onto a card')
        .addStringOption((opt) =>
          opt.setName('dye').setDescription('Which dye you own').setRequired(true).setAutocomplete(true),
        )
        .addStringOption((opt) =>
          opt.setName('card').setDescription('Card code, e.g. K7M2XA').setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('remove')
        .setDescription("Wash the dye off a card (it returns to your inventory)")
        .addStringOption((opt) =>
          opt.setName('card').setDescription('Card code, e.g. K7M2XA').setRequired(true),
        ),
    )
    .addSubcommand((sub) => sub.setName('inventory').setDescription('Your unapplied dyes'))
    .addSubcommand((sub) =>
      sub.setName('simulate').setDescription('Sandbox-only: 100 FREE simulated dye rolls (nothing is purchased)'),
    ),

  async autocomplete(interaction) {
    const query = interaction.options.getFocused().toLowerCase();
    const dyes = await prisma.dye.findMany({
      where: { ownerId: interaction.user.id, cardId: null },
      orderBy: { createdAt: 'desc' },
      take: 25,
    });
    await interaction.respond(
      dyes
        .filter((d) => !query || d.name.toLowerCase().includes(query) || String(d.id) === query)
        .slice(0, 25)
        .map((d) => ({ name: `${dyeLabel(d)} — ${d.color} #${d.id}`, value: String(d.id) })),
    );
  },

  async execute(interaction) {
    const userId = interaction.user.id;
    const sub = interaction.options.getSubcommand();
    await ensureUser(userId);

    // ---------- buy: roll a random dye ----------
    if (sub === 'buy') {
      const result = await runDyeBuy(userId);
      if (!result.ok) {
        await interaction.reply({ content: result.message, flags: MessageFlags.Ephemeral });
        return;
      }
      await interaction.reply({ embeds: result.embeds, files: result.files, components: result.components });
      return;
    }

    // ---------- simulate: 100 free seeded rolls (sandbox-only) ----------
    if (sub === 'simulate') {
      if (!(await isSandbox(userId))) {
        await interaction.reply({
          content: '🧪 The dye simulator is sandbox-only — enter with `/sandbox on` first, then try again.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      const seed = Math.floor(Math.random() * 0xffffffff);
      const summary = buildSimSummary(seed);
      await interaction.reply({ embeds: summary.embeds, components: summary.components });
      return;
    }

    // ---------- inventory ----------
    if (sub === 'inventory') {
      // Paginated + filterable view with rendered swatches — see lib/dyeInventoryView.ts
      const view = await buildDyeInventoryPage(userId, interaction.user.username, 0, DEFAULT_DYE_FILTER);
      await interaction.reply(view);
      return;
    }

    // apply & remove both need a target card
    const code = normalizeCode(interaction.options.getString('card', true));

    // ---------- remove ----------
    if (sub === 'remove') {
      const reply = await removeDye(userId, code);
      await interaction.reply({ content: reply.message, flags: reply.ok ? undefined : MessageFlags.Ephemeral });
      return;
    }

    // ---------- apply ----------
    const dyeId = Number.parseInt(interaction.options.getString('dye', true), 10);
    const result = await applyDye(userId, dyeId, code);
    if (!result.ok || !result.dye) {
      await interaction.reply({ content: result.message, flags: MessageFlags.Ephemeral });
      return;
    }

    // Re-fetch for the rendered preview (the DB write already succeeded).
    const card = await prisma.card.findUnique({ where: { code }, include: { definition: true } });
    if (!card) {
      await interaction.reply(result.message);
      return;
    }
    const owned = result.dye;
    const info = rarityInfo(card.definition.rarity);
    const image = await renderCard({
      ...card.definition,
      printNumber: card.printNumber,
      condition: card.condition,
      level: card.level,
      dye: { color: owned.color, pattern: owned.pattern, mystic: owned.mystic },
      morph: card.morph,
    });
    const embed = new EmbedBuilder()
      .setTitle(`🎨 Dyed ${card.definition.name}`)
      .setColor(info.color)
      .setDescription(`Applied **${dyeLabel(owned)}** to \`${card.code}\`.`)
      .setImage('attachment://card.png');
    await interaction.reply({ embeds: [embed], files: [new AttachmentBuilder(image, { name: 'card.png' })] });
  },
};
