// Duel system in the spirit of Karuta's dojo/clan wars: two cards fight using
// their graded stats, the loser takes more durability damage, and both sides'
// clans earn war points.
//
// Flow (fully stateless — all state rides in customIds):
//   /battle → challenge message with buttons  bt:a:… / bt:d:…
//   opponent clicks Accept → modal  btm:…  asks for THEIR card code
//   modal submit → validate both cards → simulate → apply results in one
//   transaction → edit the challenge message into a battle report
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonInteraction,
  EmbedBuilder,
  MessageFlags,
  ModalBuilder,
  ModalSubmitInteraction,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { Prisma } from '@prisma/client';
import { normalizeCode } from './codes';
import { GAME } from './constants';
import { conditionInfo } from './condition';
import { ensureUser, prisma } from './db';
import { isCardListed } from './market';
import { rarityInfo } from './rarity';
import { renderDropRow } from './render';
import { isSandbox } from './sandbox';
import { CardStats, computeStats } from './stats';
import { formatDuration } from './time';

export type BattleCard = Prisma.CardGetPayload<{ include: { definition: true; frame: true; dye: true } }>;

export function battleCooldownRemaining(lastBattle: Date | null): number {
  if (!lastBattle) return 0;
  return Math.max(0, lastBattle.getTime() + GAME.battleCooldownMin * 60 * 1000 - Date.now());
}

export async function handleBattleButton(interaction: ButtonInteraction, parts: string[]): Promise<void> {
  const [action, challengerId, opponentId, challengerCode] = parts;

  if (action === 'd') {
    if (interaction.user.id !== challengerId && interaction.user.id !== opponentId) {
      await interaction.reply({ content: 'This challenge is not yours to decline.', flags: MessageFlags.Ephemeral });
      return;
    }
    await interaction.update({
      embeds: [
        EmbedBuilder.from(interaction.message.embeds[0])
          .setColor(0xe74c3c)
          .setFooter({ text: `Declined by ${interaction.user.username}` }),
      ],
      components: [],
    });
    return;
  }

  // Accept → ask the opponent which card they're fighting with
  if (interaction.user.id !== opponentId) {
    await interaction.reply({ content: 'Only the challenged player can accept.', flags: MessageFlags.Ephemeral });
    return;
  }

  const modal = new ModalBuilder()
    .setCustomId(`btm:${challengerId}:${opponentId}:${challengerCode}`)
    .setTitle('Choose your fighter')
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('card_code')
          .setLabel('Your card code (see /collection)')
          .setPlaceholder('e.g. K7M2XA')
          .setStyle(TextInputStyle.Short)
          .setMinLength(4)
          .setMaxLength(10)
          .setRequired(true),
      ),
    );
  await interaction.showModal(modal);
}

export async function handleBattleModal(interaction: ModalSubmitInteraction): Promise<void> {
  if (!interaction.isFromMessage()) return;
  const [, challengerId, opponentId, challengerCode] = interaction.customId.split(':');
  const opponentCode = normalizeCode(interaction.fields.getTextInputValue('card_code'));

  // Re-validate everything at fight time — cards may have been traded away or
  // injured since the challenge was posted.
  const [challengerCard, opponentCard] = await Promise.all([
    prisma.card.findUnique({ where: { code: challengerCode }, include: { definition: true, frame: true, dye: true } }),
    prisma.card.findUnique({ where: { code: opponentCode }, include: { definition: true, frame: true, dye: true } }),
  ]);

  const fail = async (content: string) => {
    await interaction.reply({ content, flags: MessageFlags.Ephemeral });
  };

  if (!challengerCard || challengerCard.ownerId !== challengerId) {
    await fail('The challenger no longer owns their card — challenge is void.');
    return;
  }
  if (!opponentCard || opponentCard.ownerId !== opponentId) {
    await fail(`You don't own a card with code \`${opponentCode}\`. Check /collection.`);
    return;
  }
  if (challengerCard.durability <= 0) {
    await fail("The challenger's card is injured — challenge is void.");
    return;
  }
  if (opponentCard.durability <= 0) {
    await fail(`**${opponentCard.definition.name}** is injured (0% durability). Use /repair first or pick another card.`);
    return;
  }
  if (await isCardListed(challengerCard.id)) {
    await fail("The challenger's card is listed on the market — challenge is void.");
    return;
  }
  if (await isCardListed(opponentCard.id)) {
    await fail(`**${opponentCard.definition.name}** is listed on the market — /market cancel it first or pick another card.`);
    return;
  }

  // Sandbox isolation: testers only fight testers, and only with sandbox
  // cards, so no real card wears down on fake stakes.
  const challengerSandbox = await isSandbox(challengerId);
  const opponentSandbox = await isSandbox(opponentId);
  if (challengerSandbox !== opponentSandbox) {
    await fail('🧪 Sandbox testers can only battle other users in sandbox mode.');
    return;
  }
  if (challengerSandbox && (!challengerCard.sandboxed || !opponentCard.sandboxed)) {
    await fail('🧪 Sandbox battles must use 🧪 sandbox cards (pull some with /sandbox pull100).');
    return;
  }

  const [challengerUser, opponentUser] = await Promise.all([
    ensureUser(challengerId),
    ensureUser(opponentId),
  ]);
  // Each side's cooldown is waived only if THAT user is a sandbox tester
  if (!(await isSandbox(challengerId))) {
    const challengerCd = battleCooldownRemaining(challengerUser.lastBattle);
    if (challengerCd > 0) {
      await fail(`The challenger is on battle cooldown for **${formatDuration(challengerCd)}**.`);
      return;
    }
  }
  if (!(await isSandbox(opponentId))) {
    const opponentCd = battleCooldownRemaining(opponentUser.lastBattle);
    if (opponentCd > 0) {
      await fail(`You can battle again in **${formatDuration(opponentCd)}**.`);
      return;
    }
  }

  const challengerStats = computeStats({ ...challengerCard, frameSlug: challengerCard.frame?.frameSlug ?? null, hasDye: Boolean(challengerCard.dye) });
  const opponentStats = computeStats({ ...opponentCard, frameSlug: opponentCard.frame?.frameSlug ?? null, hasDye: Boolean(opponentCard.dye) });
  const result = simulate(
    { card: challengerCard, stats: challengerStats },
    { card: opponentCard, stats: opponentStats },
  );

  const winnerSide = result.winner === 'a'
    ? { userId: challengerId, card: challengerCard }
    : { userId: opponentId, card: opponentCard };
  const loserSide = result.winner === 'a'
    ? { userId: opponentId, card: opponentCard }
    : { userId: challengerId, card: challengerCard };

  await prisma.$transaction(async (tx) => {
    const now = new Date();
    await tx.user.update({
      where: { id: winnerSide.userId },
      data: {
        tickets: { increment: GAME.battleRewardWinTickets },
        balance: { increment: GAME.battleRewardWinDust },
        lastBattle: now,
      },
    });
    await tx.user.update({
      where: { id: loserSide.userId },
      data: { balance: { increment: GAME.battleRewardLossDust }, lastBattle: now },
    });
    await tx.card.update({
      where: { id: winnerSide.card.id },
      data: { durability: Math.max(0, winnerSide.card.durability - GAME.battleDurabilityLossWin) },
    });
    await tx.card.update({
      where: { id: loserSide.card.id },
      data: { durability: Math.max(0, loserSide.card.durability - GAME.battleDurabilityLossLoss) },
    });

    // Clan war points, if either fighter belongs to a clan.
    // Sandbox battles never touch the real clan war.
    if (!challengerSandbox) {
      for (const [userId, points] of [
        [winnerSide.userId, GAME.clanWarPointsWin],
        [loserSide.userId, GAME.clanWarPointsLoss],
      ] as const) {
        const membership = await tx.clanMember.findUnique({ where: { userId } });
        if (membership) {
          await tx.clanMember.update({ where: { userId }, data: { points: { increment: points } } });
          await tx.clan.update({ where: { id: membership.clanId }, data: { warPoints: { increment: points } } });
        }
      }
    }
  });

  const image = await renderDropRow([
    {
      ...challengerCard.definition,
      printNumber: challengerCard.printNumber,
      condition: challengerCard.condition,
      level: challengerCard.level,
      frameSlug: challengerCard.frame?.frameSlug ?? null,
      dye: challengerCard.dye,
      morph: challengerCard.morph,
    },
    {
      ...opponentCard.definition,
      printNumber: opponentCard.printNumber,
      condition: opponentCard.condition,
      level: opponentCard.level,
      frameSlug: opponentCard.frame?.frameSlug ?? null,
      dye: opponentCard.dye,
      morph: opponentCard.morph,
    },
  ]);

  const winnerInjured =
    winnerSide.card.durability - GAME.battleDurabilityLossWin <= 0;
  const loserInjured =
    loserSide.card.durability - GAME.battleDurabilityLossLoss <= 0;

  const embed = new EmbedBuilder()
    .setTitle('⚔️ Battle Report')
    .setDescription(result.log.join('\n'))
    .addFields(
      {
        name: `${challengerCard.definition.name} (v${challengerCard.printNumber})`,
        value: statLine(challengerStats, result.aHpLeft),
        inline: true,
      },
      {
        name: `${opponentCard.definition.name} (v${opponentCard.printNumber})`,
        value: statLine(opponentStats, result.bHpLeft),
        inline: true,
      },
      {
        name: 'Result',
        value:
          `🏆 <@${winnerSide.userId}>'s **${winnerSide.card.definition.name}** wins! ` +
          `${GAME.ticketSymbol} +${GAME.battleRewardWinTickets} & ${GAME.dustSymbol} +${GAME.battleRewardWinDust} ` +
          `(loser ${GAME.dustSymbol} +${GAME.battleRewardLossDust})\n` +
          `Durability: winner −${GAME.battleDurabilityLossWin}, loser −${GAME.battleDurabilityLossLoss}` +
          (winnerInjured ? `\n🤕 **${winnerSide.card.definition.name}** is now injured — /repair to heal.` : '') +
          (loserInjured ? `\n🤕 **${loserSide.card.definition.name}** is now injured — /repair to heal.` : ''),
      },
    )
    .setColor(rarityInfo(winnerSide.card.definition.rarity).color)
    .setImage('attachment://battle.png');

  await interaction.update({
    content: `<@${challengerId}> vs <@${opponentId}>`,
    embeds: [embed],
    components: [],
    files: [new AttachmentBuilder(image, { name: 'battle.png' })],
  });
}

function statLine(stats: CardStats, hpLeft: number): string {
  return (
    `⚔️ ${stats.atk} · ❤️ ${hpLeft}/${stats.hp} · 💨 ${stats.spd}\n` +
    `Power ${stats.power} (${stats.vanity}/${stats.purity}/${stats.swiftness})`
  );
}

export interface Fighter {
  card: BattleCard;
  stats: CardStats;
}

export interface BattleResult {
  winner: 'a' | 'b';
  log: string[]; // trimmed to fit a Discord embed
  fullLog: string[]; // every line, untrimmed — the website's turn-by-turn replay
  aHpLeft: number;
  bHpLeft: number;
}

/** Core auto-battle engine — also reused by ranked matchmaking (lib/matchmaking.ts). */
export function simulate(a: Fighter, b: Fighter): BattleResult {
  let aHp = a.stats.hp;
  let bHp = b.stats.hp;
  const log: string[] = [];

  // Faster card strikes first; ties are a coin flip
  let attackerIsA = a.stats.spd === b.stats.spd ? Math.random() < 0.5 : a.stats.spd > b.stats.spd;
  log.push(`💨 **${(attackerIsA ? a : b).card.definition.name}** is faster and strikes first!`);

  for (let strike = 0; strike < GAME.battleMaxStrikes && aHp > 0 && bHp > 0; strike++) {
    const attacker = attackerIsA ? a : b;
    const defender = attackerIsA ? b : a;
    const crit = Math.random() < 0.12;
    const damage = Math.max(1, Math.round(attacker.stats.atk * (0.85 + Math.random() * 0.3) * (crit ? 1.6 : 1)));

    if (attackerIsA) bHp = Math.max(0, bHp - damage);
    else aHp = Math.max(0, aHp - damage);

    log.push(
      `${crit ? '💥' : '⚔️'} **${attacker.card.definition.name}** hits **${defender.card.definition.name}** for ${damage}${crit ? ' (CRIT!)' : ''}`,
    );
    attackerIsA = !attackerIsA;
  }

  let winner: 'a' | 'b';
  if (aHp <= 0) winner = 'b';
  else if (bHp <= 0) winner = 'a';
  else {
    // Strike cap reached — higher remaining HP fraction takes it
    winner = aHp / a.stats.hp >= bHp / b.stats.hp ? 'a' : 'b';
    log.push('⏱️ The referee calls it on remaining stamina!');
  }
  log.push(`🏆 **${(winner === 'a' ? a : b).card.definition.name}** wins!`);

  // Keep the log embed-friendly: first line + the closing action
  const MAX_LINES = 12;
  const trimmed =
    log.length > MAX_LINES
      ? [...log.slice(0, 2), `… *${log.length - MAX_LINES} strikes omitted* …`, ...log.slice(-(MAX_LINES - 3))]
      : log;

  return { winner, log: trimmed, fullLog: log, aHpLeft: aHp, bHpLeft: bHp };
}
