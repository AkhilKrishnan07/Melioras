import { PrismaClient } from '@prisma/client';

export const prisma = new PrismaClient();

/** Ensure a User row exists for a Discord user and return it. */
export async function ensureUser(id: string) {
  return prisma.user.upsert({
    where: { id },
    update: {},
    create: { id },
  });
}
