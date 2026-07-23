// Shared frame / banner / dye actions — one code path for the Discord commands
// (/frame, /banner, /dye) and the website. Every currency move uses a
// conditional updateMany guard; every card mutation re-checks ownership and
// honors sandbox protection, exactly like the original command handlers did.
import { Dye } from '@prisma/client';
import { normalizeCode } from './codes';
import { GAME } from './constants';
import { bannerInfo, frameInfo } from './cosmetics';
import { ensureUser, prisma } from './db';
import { buyDye } from './dyeShop';
import { dyeLabel } from './dyeGen';
import { isRealCardProtected, SANDBOX_PROTECT_MSG } from './sandbox';

export interface CosmeticReply {
  ok: boolean;
  message: string;
}

class InsufficientGemsError extends Error {}

// ---------------------------------------------------------------------------
// Frames
// ---------------------------------------------------------------------------

export async function buyFrame(userId: string, slug: string): Promise<CosmeticReply> {
  const def = frameInfo(slug);
  if (!def) return { ok: false, message: 'Unknown frame.' };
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
      return { ok: false, message: `**${def.name}** costs ${GAME.gemSymbol} ${def.priceGems} ${GAME.gemName}. Earn ${GAME.gemName} from daily claims and war-season placements.` };
    }
    throw err;
  }
  return { ok: true, message: `🖼️ Bought **${def.name}** for ${GAME.gemSymbol} ${def.priceGems}! Apply it to one of your cards.` };
}

export async function applyFrame(userId: string, slug: string, rawCode: string): Promise<CosmeticReply> {
  const def = frameInfo(slug);
  if (!def) return { ok: false, message: 'Unknown frame.' };
  const code = normalizeCode(rawCode);
  const card = await prisma.card.findUnique({ where: { code }, include: { definition: true, frame: true } });
  if (!card || card.ownerId !== userId) return { ok: false, message: `You don't own a card with code \`${code}\`.` };
  if (await isRealCardProtected(userId, card.sandboxed)) return { ok: false, message: SANDBOX_PROTECT_MSG };
  if (card.frame) return { ok: false, message: 'That card already has a frame — remove it first.' };

  const item = await prisma.userFrame.findFirst({ where: { userId, frameSlug: def.slug, cardId: null } });
  if (!item) return { ok: false, message: `You don't have an unapplied **${def.name}** — buy one first.` };

  const applied = await prisma.userFrame.updateMany({ where: { id: item.id, cardId: null }, data: { cardId: card.id } });
  if (applied.count === 0) return { ok: false, message: 'That frame was just used elsewhere — try again.' };
  return { ok: true, message: `🖼️ **${def.name}** applied to **${card.definition.name}** \`${card.code}\`!` };
}

export async function removeFrame(userId: string, rawCode: string): Promise<CosmeticReply> {
  const code = normalizeCode(rawCode);
  const card = await prisma.card.findUnique({ where: { code }, include: { definition: true, frame: true } });
  if (!card || card.ownerId !== userId) return { ok: false, message: `You don't own a card with code \`${code}\`.` };
  if (!card.frame) return { ok: false, message: 'That card has no frame.' };
  await prisma.userFrame.update({ where: { id: card.frame.id }, data: { cardId: null } });
  const def = frameInfo(card.frame.frameSlug);
  return { ok: true, message: `Removed **${def?.name ?? card.frame.frameSlug}** from **${card.definition.name}** — back in your inventory.` };
}

// ---------------------------------------------------------------------------
// Banners
// ---------------------------------------------------------------------------

export async function buyBanner(userId: string, slug: string): Promise<CosmeticReply> {
  const def = bannerInfo(slug);
  if (!def) return { ok: false, message: 'Unknown banner.' };
  await ensureUser(userId);
  const owned = await prisma.userBanner.findUnique({ where: { userId_bannerSlug: { userId, bannerSlug: def.slug } } });
  if (owned) return { ok: false, message: `You already own **${def.name}** — equip it!` };
  try {
    await prisma.$transaction(async (tx) => {
      const paid = await tx.user.updateMany({
        where: { id: userId, gems: { gte: def.priceGems } },
        data: { gems: { decrement: def.priceGems } },
      });
      if (paid.count === 0) throw new InsufficientGemsError();
      await tx.userBanner.create({ data: { userId, bannerSlug: def.slug } });
      await tx.user.update({ where: { id: userId }, data: { bannerSlug: def.slug } });
    });
  } catch (err) {
    if (err instanceof InsufficientGemsError) {
      return { ok: false, message: `**${def.name}** costs ${GAME.gemSymbol} ${def.priceGems} ${GAME.gemName} — earn ${GAME.gemName} from daily claims and war seasons.` };
    }
    throw err;
  }
  return { ok: true, message: `🖼️ **${def.name}** bought and equipped!` };
}

export async function equipBanner(userId: string, slug: string): Promise<CosmeticReply> {
  const def = bannerInfo(slug);
  if (!def) return { ok: false, message: 'Unknown banner.' };
  await ensureUser(userId);
  const owned = await prisma.userBanner.findUnique({ where: { userId_bannerSlug: { userId, bannerSlug: def.slug } } });
  if (!owned) return { ok: false, message: `You don't own **${def.name}** yet — buy it first.` };
  await prisma.user.update({ where: { id: userId }, data: { bannerSlug: def.slug } });
  return { ok: true, message: `✅ **${def.name}** equipped!` };
}

export async function unequipBanner(userId: string): Promise<CosmeticReply> {
  await ensureUser(userId);
  await prisma.user.update({ where: { id: userId }, data: { bannerSlug: null } });
  return { ok: true, message: 'Back to the default banner.' };
}

// ---------------------------------------------------------------------------
// Dyes
// ---------------------------------------------------------------------------

/** Web-friendly wrapper over the shared dye-roll transaction. */
export async function buyDyeWeb(userId: string): Promise<CosmeticReply> {
  const result = await buyDye(userId);
  if (!result.ok) {
    return { ok: false, message: `A dye costs ${GAME.gemSymbol} ${GAME.dyeCostGems} ${GAME.gemName} — earn ${GAME.gemName} from daily claims and war seasons.` };
  }
  return {
    ok: true,
    message: `${result.dye.mystic ? '✦ MYSTIC! ' : '🎨 '}You rolled **${dyeLabel(result.dye)}** (#${result.dye.id})! Apply it to a card. ${GAME.gemSymbol} ${result.gemsLeft} left.`,
  };
}

export interface DyeApplyResult extends CosmeticReply {
  dye?: Dye;
}

export async function applyDye(userId: string, dyeId: number, rawCode: string): Promise<DyeApplyResult> {
  const code = normalizeCode(rawCode);
  const card = await prisma.card.findUnique({ where: { code }, include: { definition: true, dye: true } });
  if (!card || card.ownerId !== userId) return { ok: false, message: `You don't own a card with code \`${code}\`.` };
  if (await isRealCardProtected(userId, card.sandboxed)) return { ok: false, message: SANDBOX_PROTECT_MSG };

  const owned = await prisma.dye.findFirst({ where: { id: dyeId, ownerId: userId } });
  if (!owned) return { ok: false, message: 'That dye is not in your inventory.' };
  if (owned.cardId) return { ok: false, message: 'That dye is already applied to another card — remove it there first.' };
  if (card.dye) return { ok: false, message: 'That card already has a dye — remove it first.' };

  const applied = await prisma.dye.updateMany({ where: { id: owned.id, cardId: null, ownerId: userId }, data: { cardId: card.id } });
  if (applied.count === 0) return { ok: false, message: 'That dye was just used elsewhere — try again.' };
  return { ok: true, dye: owned, message: `🎨 Applied **${dyeLabel(owned)}** to **${card.definition.name}** \`${card.code}\`.` };
}

export async function removeDye(userId: string, rawCode: string): Promise<CosmeticReply> {
  const code = normalizeCode(rawCode);
  const card = await prisma.card.findUnique({ where: { code }, include: { definition: true, dye: true } });
  if (!card || card.ownerId !== userId) return { ok: false, message: `You don't own a card with code \`${code}\`.` };
  if (await isRealCardProtected(userId, card.sandboxed)) return { ok: false, message: SANDBOX_PROTECT_MSG };
  if (!card.dye) return { ok: false, message: 'That card is not dyed.' };
  await prisma.dye.update({ where: { id: card.dye.id }, data: { cardId: null } });
  return { ok: true, message: `🧼 Washed **${dyeLabel(card.dye)}** off **${card.definition.name}** — back in your inventory.` };
}
