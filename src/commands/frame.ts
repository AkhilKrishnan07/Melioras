import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { normalizeCode } from '../lib/codes';
import { GAME } from '../lib/constants';
import { allFrames, frameInfo } from '../lib/cosmetics';
import { ensureUser, prisma } from '../lib/db';
import { isRealCardProtected, SANDBOX_PROTECT_MSG } from '../lib/sandbox';
import type { Command } from './types';

class InsufficientGemsError extends Error {}

export const frame: Command = {
  data: new SlashCommandBuilder()
    .setName('frame')
    .setDescription('Buy, apply, and manage cosmetic frames')
    .addSubcommand((sub) =>
      sub
        .setName('buy')
        .setDescription(`Buy a frame with ${GAME.gemName} (see /shop frames)`)
        .addStringOption((opt) =>
          opt.setName('name').setDescription('Which frame').setRequired(true).setAutocomplete(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('apply')
        .setDescription('Put an owned frame on one of your cards')
        .addStringOption((opt) =>
          opt.setName('name').setDescription('Which frame').setRequired(true).setAutocomplete(true),
        )
        .addStringOption((opt) =>
          opt.setName('card').setDescription('Card code, e.g. K7M2XA').setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('remove')
        .setDescription("Take the frame off a card (returns to the frame owner's inventory)")
        .addStringOption((opt) =>
          opt.setName('card').setDescription('Card code, e.g. K7M2XA').setRequired(true),
        ),
    ),

  async autocomplete(interaction) {
    const query = interaction.options.getFocused().toLowerCase();
    const matches = allFrames()
      .filter((f) => !query || f.name.toLowerCase().includes(query) || f.slug.includes(query))
      .slice(0, 25);
    await interaction.respond(
      matches.map((f) => ({
        name: `${f.name} — ${f.priceGems} ${GAME.gemName}${f.premium ? ' (premium)' : ''}`,
        value: f.slug,
      })),
    );
  },

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    const userId = interaction.user.id;

    if (sub === 'buy') {
      const def = frameInfo(interaction.options.getString('name', true));
      if (!def) {
        await interaction.reply({ content: 'Unknown frame — pick one from the autocomplete.', flags: MessageFlags.Ephemeral });
        return;
      }
      await ensureUser(userId);
      try {
        await prisma.$transaction(async (tx) => {
          const paid = await tx.user.updateMany({
            where: { id: userId, gems: { gte: def.priceGems } },
            data: { gems: { decrement: def.priceGems } },
          });
          if (paid.count === 0) throw new InsufficientGemsError();
          await tx.userFrame.create({ data: { userId, frameSlug: def.slug } });
        });
      } catch (err) {
        if (err instanceof InsufficientGemsError) {
          await interaction.reply({
            content:
              `**${def.name}** costs ${GAME.gemSymbol} **${def.priceGems} ${GAME.gemName}**. ` +
              `Earn ${GAME.gemName} from /daily and clan war season placements.`,
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        throw err;
      }
      await interaction.reply(
        `🖼️ Bought **${def.name}** for ${GAME.gemSymbol} ${def.priceGems}! Apply it with \`/frame apply\`.`,
      );
      return;
    }

    if (sub === 'apply') {
      const def = frameInfo(interaction.options.getString('name', true));
      if (!def) {
        await interaction.reply({ content: 'Unknown frame — pick one from the autocomplete.', flags: MessageFlags.Ephemeral });
        return;
      }
      const code = normalizeCode(interaction.options.getString('card', true));
      const card = await prisma.card.findUnique({ where: { code }, include: { definition: true, frame: true } });
      if (!card || card.ownerId !== userId) {
        await interaction.reply({ content: `You don't own a card with code \`${code}\`.`, flags: MessageFlags.Ephemeral });
        return;
      }
      if (await isRealCardProtected(userId, card.sandboxed)) {
        await interaction.reply({ content: SANDBOX_PROTECT_MSG, flags: MessageFlags.Ephemeral });
        return;
      }
      if (card.frame) {
        await interaction.reply({
          content: `That card already has a frame — \`/frame remove card:${code}\` first.`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      const item = await prisma.userFrame.findFirst({
        where: { userId, frameSlug: def.slug, cardId: null },
      });
      if (!item) {
        await interaction.reply({
          content: `You don't have an unapplied **${def.name}** — buy one with \`/frame buy\` (see /shop frames).`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      // Conditional update: the item might have been applied elsewhere concurrently
      const applied = await prisma.userFrame.updateMany({
        where: { id: item.id, cardId: null },
        data: { cardId: card.id },
      });
      if (applied.count === 0) {
        await interaction.reply({ content: 'That frame was just used elsewhere — try again.', flags: MessageFlags.Ephemeral });
        return;
      }
      await interaction.reply(
        `🖼️ **${def.name}** applied to **${card.definition.name}** \`${card.code}\`! See it with \`/view code:${card.code}\`.`,
      );
      return;
    }

    // remove
    const code = normalizeCode(interaction.options.getString('card', true));
    const card = await prisma.card.findUnique({ where: { code }, include: { definition: true, frame: true } });
    if (!card || card.ownerId !== userId) {
      await interaction.reply({ content: `You don't own a card with code \`${code}\`.`, flags: MessageFlags.Ephemeral });
      return;
    }
    if (!card.frame) {
      await interaction.reply({ content: 'That card has no frame.', flags: MessageFlags.Ephemeral });
      return;
    }
    await prisma.userFrame.update({ where: { id: card.frame.id }, data: { cardId: null } });
    const def = frameInfo(card.frame.frameSlug);
    await interaction.reply(
      `Removed **${def?.name ?? card.frame.frameSlug}** from **${card.definition.name}** — returned to <@${card.frame.userId}>'s inventory (see /inventory).`,
    );
  },
};
