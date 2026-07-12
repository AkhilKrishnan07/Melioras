import { PrismaClient } from '@prisma/client';

const p = new PrismaClient();

async function main() {
  const defs = await p.cardDefinition.groupBy({ by: ['rarity'], _count: { _all: true } });
  const series = await p.cardDefinition.groupBy({ by: ['series'], _count: { _all: true } });
  const minted = await p.card.findMany({ include: { definition: true }, orderBy: { createdAt: 'asc' } });
  const users = await p.user.count();
  console.log('Definitions by rarity:', JSON.stringify(defs));
  console.log('Series:', series.map((s) => `${s.series} (${s._count._all})`).join(', '));
  console.log('Users:', users);
  console.log(`Minted cards (${minted.length}):`);
  for (const c of minted) {
    console.log(
      `  ${c.code} ${c.definition.name} [${c.definition.rarity}] v${c.printNumber} ${c.condition} dur=${c.durability} owner=${c.ownerId}`,
    );
  }
}

main().finally(() => p.$disconnect());
