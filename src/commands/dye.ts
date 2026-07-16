import { AttachmentBuilder, EmbedBuilder, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { normalizeCode } from '../lib/codes';
import { GAME } from '../lib/constants';
import { ensureUser, prisma } from '../lib/db';
import { dyeLabel } from '../lib/dyeGen';
import { runDyeBuy } from '../lib/dyeShop';
import { buildSimSummary } from '../lib/dyeSim';
import { rarityInfo } from '../lib/rarity';
import { renderCard } from '../lib/render';
import { isRealCardProtected, isSandbox, SANDBOX_PROTECT_MSG } from '../lib/sandbox';
import type { Command } from './types';

const INVENTORY_LIMIT = 25;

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
      const dyes = await prisma.dye.findMany({
        where: { ownerId: userId, cardId: null },
        orderBy: { createdAt: 'desc' },
        take: 40,
      });
      const embed = new EmbedBuilder()
        .setTitle(`🎨 ${interaction.user.username}'s Dyes`)
        .setColor(0xe91e63)
        .setDescription(
          dyes.length > 0
            ? dyes.map((d) => `${d.mystic ? '✦' : '•'} \`#${d.id}\` **${dyeLabel(d)}** — ${d.pattern} \`${d.color}\``).join('\n')
            : '*No unapplied dyes. Roll one with `/dye buy`!*',
        )
        .setFooter({ text: 'Apply with /dye apply · dyes travel with a card when traded' });
      await interaction.reply({ embeds: [embed] });
      return;
    }

    // apply & remove both need a target card
    const code = normalizeCode(interaction.options.getString('card', true));
    const card = await prisma.card.findUnique({ where: { code }, include: { definition: true, dye: true } });
    if (!card || card.ownerId !== userId) {
      await interaction.reply({ content: `You don't own a card with code \`${code}\`.`, flags: MessageFlags.Ephemeral });
      return;
    }
    if (await isRealCardProtected(userId, card.sandboxed)) {
      await interaction.reply({ content: SANDBOX_PROTECT_MSG, flags: MessageFlags.Ephemeral });
      return;
    }

    // ---------- remove ----------
    if (sub === 'remove') {
      if (!card.dye) {
        await interaction.reply({ content: 'That card is not dyed.', flags: MessageFlags.Ephemeral });
        return;
      }
      await prisma.dye.update({ where: { id: card.dye.id }, data: { cardId: null } });
      await interaction.reply(`🧼 Washed **${dyeLabel(card.dye)}** off **${card.definition.name}** — it's back in your inventory.`);
      return;
    }

    // ---------- apply ----------
    const dyeId = Number.parseInt(interaction.options.getString('dye', true), 10);
    const owned = await prisma.dye.findFirst({ where: { id: dyeId, ownerId: userId } });
    if (!owned) {
      await interaction.reply({ content: 'That dye is not in your inventory — check `/dye inventory`.', flags: MessageFlags.Ephemeral });
      return;
    }
    if (owned.cardId) {
      await interaction.reply({ content: 'That dye is already applied to another card — remove it there first.', flags: MessageFlags.Ephemeral });
      return;
    }
    if (card.dye) {
      await interaction.reply({
        content: `That card already has a dye — \`/dye remove card:${code}\` first.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    // Conditional update guards against the dye being applied elsewhere concurrently
    const applied = await prisma.dye.updateMany({ where: { id: owned.id, cardId: null, ownerId: userId }, data: { cardId: card.id } });
    if (applied.count === 0) {
      await interaction.reply({ content: 'That dye was just used elsewhere — try again.', flags: MessageFlags.Ephemeral });
      return;
    }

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
