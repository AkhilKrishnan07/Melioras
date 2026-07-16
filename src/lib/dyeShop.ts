// Shared dye-roll execution — used by /dye buy and the "Buy another" button.
// Mirrors lib/gacha.ts: an outcome object the caller replies with, plus the
// re-roll button row. Sandbox rolls are allowed but tagged `sandboxed` so
// exitSandbox wipes them (and the gem snapshot restore refunds the cost).
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
} from 'discord.js';
import { GAME } from './constants';
import { ensureUser, prisma } from './db';
import { dyeLabel, generateDye } from './dyeGen';
import { renderDyeSwatch } from './dyeSwatch';
import { isSandbox } from './sandbox';

class InsufficientGemsError extends Error {}

export type DyeBuyOutcome =
  | { ok: true; embeds: EmbedBuilder[]; files: AttachmentBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] }
  | { ok: false; message: string };

export function buyAgainRow(): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId('dye:again')
      .setLabel(`Buy another — ${GAME.dyeCostGems} ${GAME.gemSymbol}`)
      .setStyle(ButtonStyle.Secondary),
  );
}

export type BoughtDye = Awaited<ReturnType<typeof prisma.dye.create>>;
export type BuyDyeResult = { ok: true; dye: BoughtDye; gemsLeft: number } | { ok: false; reason: 'no-gems' };

/** Core dye-roll transaction — conditional gem decrement, mint, balance read-back. */
export async function buyDye(userId: string): Promise<BuyDyeResult> {
  await ensureUser(userId);
  const inSandbox = await isSandbox(userId);

  try {
    return await prisma.$transaction(async (tx) => {
      const paid = await tx.user.updateMany({
        where: { id: userId, gems: { gte: GAME.dyeCostGems } },
        data: { gems: { decrement: GAME.dyeCostGems } },
      });
      if (paid.count === 0) throw new InsufficientGemsError();

      const rolled = generateDye();
      const dye = await tx.dye.create({
        data: {
          ownerId: userId,
          color: rolled.color,
          pattern: rolled.pattern,
          mystic: rolled.mystic,
          name: rolled.name,
          sandboxed: inSandbox,
        },
      });
      const wallet = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { gems: true } });
      return { ok: true as const, dye, gemsLeft: wallet.gems };
    });
  } catch (err) {
    if (err instanceof InsufficientGemsError) return { ok: false, reason: 'no-gems' };
    throw err;
  }
}

export async function runDyeBuy(userId: string): Promise<DyeBuyOutcome> {
  const result = await buyDye(userId);
  if (!result.ok) {
    return {
      ok: false,
      message: `A dye costs ${GAME.gemSymbol} **${GAME.dyeCostGems} ${GAME.gemName}** — earn ${GAME.gemName} from /daily and clan war seasons.`,
    };
  }
  const { dye, gemsLeft } = result;

  const image = await renderDyeSwatch({
    color: dye.color,
    pattern: dye.pattern,
    mystic: dye.mystic,
    name: dye.name,
    id: dye.id,
  });

  const embed = new EmbedBuilder()
    .setTitle(dye.mystic ? '✦ MYSTIC DYE! ✦' : '🎨 You rolled a dye!')
    .setColor(Number.parseInt(dye.color.slice(1), 16))
    .setDescription(
      `**${dyeLabel(dye)}**\n` +
        `Pattern: **${dye.pattern}** · Color \`${dye.color}\` · ID \`#${dye.id}\`\n` +
        (dye.mystic ? '🌟 A rare **mystic** dye — holographic and one-of-a-kind!\n' : '') +
        `Apply it with \`/dye apply dye:${dye.id} card:CODE\`.` +
        (dye.sandboxed ? '\n🧪 Sandbox roll — wiped when you leave the sandbox.' : ''),
    )
    .setImage('attachment://dye.png')
    .setFooter({ text: `${GAME.gemSymbol} ${gemsLeft} ${GAME.gemName} left` });

  return {
    ok: true,
    embeds: [embed],
    files: [new AttachmentBuilder(image, { name: 'dye.png' })],
    components: [buyAgainRow()],
  };
}
