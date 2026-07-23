import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { GAME } from '../lib/constants';
import { allFrames } from '../lib/cosmetics';
import { applyFrame, buyFrame, removeFrame } from '../lib/cosmeticsActions';
import type { Command } from './types';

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

    const reply =
      sub === 'buy'
        ? await buyFrame(userId, interaction.options.getString('name', true))
        : sub === 'apply'
          ? await applyFrame(userId, interaction.options.getString('name', true), interaction.options.getString('card', true))
          : await removeFrame(userId, interaction.options.getString('card', true));

    await interaction.reply({ content: reply.message, flags: reply.ok ? undefined : MessageFlags.Ephemeral });
  },
};
