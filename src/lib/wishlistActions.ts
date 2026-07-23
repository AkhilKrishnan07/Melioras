// Wishlist add/remove — shared by /wishlist and the website's collection page.
import { GAME } from './constants';
import { ensureUser, prisma } from './db';

export interface WishReply {
  ok: boolean;
  message: string;
}

export async function addWish(userId: string, slug: string): Promise<WishReply> {
  await ensureUser(userId);
  const def = await prisma.cardDefinition.findUnique({ where: { slug } });
  if (!def) return { ok: false, message: 'Unknown character.' };

  const existing = await prisma.wishlist.findUnique({
    where: { userId_definitionId: { userId, definitionId: def.id } },
  });
  if (!existing) {
    const count = await prisma.wishlist.count({ where: { userId } });
    if (count >= GAME.wishlistMax) {
      return { ok: false, message: `Your wishlist is full (${GAME.wishlistMax}). Remove something first.` };
    }
  }
  await prisma.wishlist.upsert({
    where: { userId_definitionId: { userId, definitionId: def.id } },
    update: {},
    create: { userId, definitionId: def.id },
  });
  return { ok: true, message: `🔔 **${def.name}** added to your wishlist — you'll be pinged when they drop.` };
}

export async function removeWish(userId: string, slug: string): Promise<WishReply> {
  await ensureUser(userId);
  const def = await prisma.cardDefinition.findUnique({ where: { slug } });
  if (!def) return { ok: false, message: 'Unknown character.' };
  await prisma.wishlist.deleteMany({ where: { userId, definitionId: def.id } });
  return { ok: true, message: `**${def.name}** removed from your wishlist.` };
}
