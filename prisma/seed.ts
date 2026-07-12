// Seeds card definitions from data/characters.json. Idempotent: re-running
// updates existing characters by slug and never deletes minted cards.
import { PrismaClient } from '@prisma/client';
import * as fs from 'fs';
import * as path from 'path';

const prisma = new PrismaClient();

interface CharacterSeed {
  slug: string;
  name: string;
  series: string;
  rarity: string;
}

async function main() {
  const file = path.join(process.cwd(), 'data', 'characters.json');
  const characters: CharacterSeed[] = JSON.parse(fs.readFileSync(file, 'utf-8'));

  for (const character of characters) {
    await prisma.cardDefinition.upsert({
      where: { slug: character.slug },
      update: { name: character.name, series: character.series, rarity: character.rarity },
      create: character,
    });
  }

  const count = await prisma.cardDefinition.count();
  console.log(`Seeded ${characters.length} characters (${count} total definitions in DB).`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
