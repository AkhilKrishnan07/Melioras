import { EmbedBuilder, SlashCommandBuilder } from 'discord.js';
import { GAME } from '../lib/constants';
import { appEmoji, rarityEmoji } from '../lib/emojis';
import { RARITIES, Rarity } from '../lib/rarity';
import type { Command } from './types';

export const help: Command = {
  data: new SlashCommandBuilder().setName('help').setDescription('How to play'),
  async execute(interaction) {
    const embed = new EmbedBuilder()
      .setTitle('🎴 How to Play')
      .setColor(0x5865f2)
      .setThumbnail(interaction.client.user.displayAvatarURL())
      .setDescription(
        'Cards drop automatically while people chat. Click a button to grab one — first come, first served!',
      )
      .addFields(
        {
          name: 'Three currencies',
          value:
            `${appEmoji('ticket')} **${GAME.ticketName}** buy things: pulls, extra drops, clans. From /daily, battle wins, war seasons.\n` +
            `${appEmoji('stardust')} **${GAME.dustName}** maintain cards: repairs, upgrades, dyes. From burning cards and battling.\n` +
            `${appEmoji('gem')} **${GAME.gemName}** buy frames in /shop. From /daily and war season placements.`,
        },
        {
          name: 'Collecting',
          value: [
            `\`/daily\` — ${GAME.ticketSymbol} ${GAME.dailyTickets} ${GAME.ticketName} + ${GAME.dustSymbol} ${GAME.dailyDust} ${GAME.dustName} every day`,
            `\`/pull\` — wish (${GAME.pullCostTickets} ${GAME.ticketSymbol}): roll ${GAME.wishChoices} cards, pick one — pick fast for higher Swiftness (under 0.5s = S)`,
            `\`/drop\` — spend ${GAME.dropCostTickets} ${GAME.ticketSymbol} to summon an extra drop (you get first pick)`,
            `\`/burn code\` — destroy a card for ${GAME.dustSymbol} ${GAME.dustName}`,
            '`/collection` — browse your (or a friend\'s) cards',
            '`/view code` — inspect a specific card',
            '`/cardinfo code` — a card\'s full history: origin, owners, and trades',
            '`/lookup character` — a character\'s prints, burns, circulation, wishlists, and version owners',
          ].join('\n'),
        },
        {
          name: 'Fighting',
          value: [
            `\`/battle\` — duel another player's card for ${GAME.ticketName} and ${GAME.dustName}`,
            '`/ranked join` — enter the ranked queue; auto-matched vs a similar rank, no durability wear',
            '`/rank` — your ranked tier (Bronze → Master), record, and peak · `/ranked history` — recent matches',
            '🏆 seasonal ladder — tier rewards + top-placement bonuses paid automatically at season end',
            `\`/train\` — minigame to level a card up to Lv${GAME.maxCardLevel} (harder & pricier each level; more damage!)`,
            '`/repair` — heal a worn or injured card',
            '`/upgrade` — improve a card\'s condition (boosts Purity)',
            '`/clan` — found or join a clan; duel wins earn war points',
            '`/clan war` — weekly season standings; top 3 clans get paid at reset',
          ].join('\n'),
        },
        {
          name: 'Customizing',
          value: [
            '`/shop frames|dyes|banners` — browse cosmetics',
            `\`/frame buy/apply/remove\` — frames (${GAME.gemSymbol}) decorate a card and raise Style`,
            `\`/dye apply/remove\` — dyes (${GAME.dustSymbol}) recolor the border`,
            '`/profile` — your profile card · `/banner` — buy/equip profile banners',
            '🌈 rare **morph** cards mint with wild color variants — burn for 3× dust or collect!',
          ].join('\n'),
        },
        {
          name: 'Wishlist',
          value: '`/wishlist add/remove/view` — track characters and get pinged when they drop',
        },
        {
          name: 'Trading & Competing',
          value: [
            '`/trade with:@user` — build a flexible offer (cards, currency, frames, banners), then both confirm',
            '`/market sell/browse/buy` — list a card for a fixed price or buy one others listed',
            '`/inventory` — your currencies, cards, and frames',
            '`/leaderboard` — global rankings',
          ].join('\n'),
        },
        {
          name: 'Rarities & drop rates',
          value:
            (Object.keys(RARITIES) as Rarity[]).map((k) => `${rarityEmoji(k)} ${RARITIES[k].short} ${RARITIES[k].weight}%`).join(' · ') +
            '\nA character can exist at several rarities — each is its own card with its own art and version numbers.',
        },
        {
          name: 'Card strength',
          value:
            'Stats come from graded modifiers: **Vanity** (low version number), **Purity** (condition at claim), ' +
            '**Swiftness** (how fast you grabbed it), **Wellness** (injured or healthy), **Style** (frames & dyes). ' +
            'Battles wear durability — repair before it hits 0!',
        },
        {
          name: 'For server admins',
          value: '`/setup` — choose the drop channel, frequency, and cooldown',
        },
        {
          name: 'For flagged testers',
          value:
            '`/sandbox on|off|status` — isolated test mode: no cooldowns, gains wiped on exit\n' +
            '`/sandbox pull100` — 100 test wishes at once with a rarity summary',
        },
      );

    await interaction.reply({ embeds: [embed] });
  },
};
