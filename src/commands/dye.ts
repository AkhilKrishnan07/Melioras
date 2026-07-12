import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { normalizeCode } from '../lib/codes';
import { GAME } from '../lib/constants';
import { allDyes, dyeInfo } from '../lib/cosmetics';
import { ensureUser, prisma } from '../lib/db';
import { isRealCardProtected, SANDBOX_PROTECT_MSG } from '../lib/sandbox';
import type { Command } from './types';

class InsufficientDustError extends Error {}

export const dye: Command = {
  data: new SlashCommandBuilder()
    .setName('dye')
    .setDescription('Recolor a card\'s border (dyes are consumed on use)')
    .addSubcommand((sub) =>
      sub
        .setName('apply')
        .setDescription(`Buy a dye with ${GAME.dustName} and apply it to a card`)
        .addStringOption((opt) =>
          opt.setName('name').setDescription('Which dye (see /shop dyes)').setRequired(true).setAutocomplete(true),
        )
        .addStringOption((opt) =>
          opt.setName('card').setDescription('Card code, e.g. K7M2XA').setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('remove')
        .setDescription('Wash the dye off a card (no refund)')
        .addStringOption((opt) =>
          opt.setName('card').setDescription('Card code, e.g. K7M2XA').setRequired(true),
        ),
    ),

  async autocomplete(interaction) {
    const query = interaction.options.getFocused().toLowerCase();
    const matches = allDyes()
      .filter((d) => !query || d.name.toLowerCase().includes(query) || d.slug.includes(query))
      .slice(0, 25);
    await interaction.respond(
      matches.map((d) => ({ name: `${d.name} — ${d.priceDust} ${GAME.dustName}`, value: d.slug })),
    );
  },

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    const userId = interaction.user.id;
    const code = normalizeCode(interaction.options.getString('card', true));

    const card = await prisma.card.findUnique({ where: { code }, include: { definition: true } });
    if (!card || card.ownerId !== userId) {
      await interaction.reply({ content: `You don't own a card with code \`${code}\`.`, flags: MessageFlags.Ephemeral });
      return;
    }
    if (await isRealCardProtected(userId, card.sandboxed)) {
      await interaction.reply({ content: SANDBOX_PROTECT_MSG, flags: MessageFlags.Ephemeral });
      return;
    }

    if (sub === 'remove') {
      if (!card.dyeSlug) {
        await interaction.reply({ content: 'That card is not dyed.', flags: MessageFlags.Ephemeral });
        return;
      }
      await prisma.card.update({ where: { id: card.id }, data: { dyeSlug: null } });
      await interaction.reply(`Washed the dye off **${card.definition.name}** \`${card.code}\`.`);
      return;
    }

    const def = dyeInfo(interaction.options.getString('name', true));
    if (!def) {
      await interaction.reply({ content: 'Unknown dye — pick one from the autocomplete.', flags: MessageFlags.Ephemeral });
      return;
    }

    await ensureUser(userId);
    try {
      await prisma.$transaction(async (tx) => {
        const paid = await tx.user.updateMany({
          where: { id: userId, balance: { gte: def.priceDust } },
          data: { balance: { decrement: def.priceDust } },
        });
        if (paid.count === 0) throw new InsufficientDustError();
        const dyed = await tx.card.updateMany({
          where: { id: card.id, ownerId: userId },
          data: { dyeSlug: def.slug },
        });
        if (dyed.count === 0) throw new Error('Card changed owners mid-dye');
      });
    } catch (err) {
      if (err instanceof InsufficientDustError) {
        await interaction.reply({
          content:
            `**${def.name}** costs ${GAME.dustSymbol} **${def.priceDust} ${GAME.dustName}** — ` +
            `burn spare cards with /burn to earn more.`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      throw err;
    }

    await interaction.reply(
      `🎨 **${card.definition.name}** \`${card.code}\` dyed **${def.name}**! See it with \`/view code:${card.code}\`.`,
    );
  },
};
