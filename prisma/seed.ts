// Seeds Characters and their CardDefinition variants from data/characters.json.
// Idempotent: re-running upserts by slug and never deletes minted cards.
//
// File shape (new): a character with one or more rarity/edition VARIANTS, each
// its own droppable CardDefinition sharing a Character grouping row.
//   { slug, name, series, sourceUrl?, seriesUrl?, malId?, anilistId?,
//     variants: [ { rarity, slug, edition? } ] }
// Backward compatible: a LEGACY entry with a top-level `rarity` and no
// `variants` is treated as one variant { rarity, slug: entry.slug, edition: 1 }.
import { PrismaClient } from '@prisma/client';
import * as fs from 'fs';
import * as path from 'path';

const prisma = new PrismaClient();

interface VariantSeed {
  rarity: string;
  slug: string;
  edition?: number;
}

interface CharacterFileEntry {
  slug: string;
  name: string;
  series: string;
  sourceUrl?: string | null;
  seriesUrl?: string | null;
  malId?: number | null;
  anilistId?: number | null;
  variants?: VariantSeed[];
  rarity?: string; // LEGACY single-rarity entries
}

/** Resolve an entry's variants, synthesizing one from a legacy `rarity` field. */
function variantsOf(entry: CharacterFileEntry): VariantSeed[] {
  if (entry.variants?.length) return entry.variants;
  if (entry.rarity) return [{ rarity: entry.rarity, slug: entry.slug, edition: 1 }];
  return [];
}

async function main() {
  const file = path.join(process.cwd(), 'data', 'characters.json');
  const entries: CharacterFileEntry[] = JSON.parse(fs.readFileSync(file, 'utf-8'));

  let variantCount = 0;
  for (const entry of entries) {
    const shared = {
      name: entry.name,
      series: entry.series,
      sourceUrl: entry.sourceUrl ?? null,
      seriesUrl: entry.seriesUrl ?? null,
      malId: entry.malId ?? null,
      anilistId: entry.anilistId ?? null,
    };
    const character = await prisma.character.upsert({
      where: { slug: entry.slug },
      update: shared,
      create: { slug: entry.slug, ...shared },
    });

    for (const v of variantsOf(entry)) {
      await prisma.cardDefinition.upsert({
        where: { slug: v.slug },
        update: { name: entry.name, series: entry.series, rarity: v.rarity, edition: v.edition ?? 1, characterId: character.id },
        create: { slug: v.slug, name: entry.name, series: entry.series, rarity: v.rarity, edition: v.edition ?? 1, characterId: character.id },
      });
      variantCount++;
    }
  }

  const count = await prisma.cardDefinition.count();
  console.log(`Seeded ${entries.length} characters (${variantCount} variants; ${count} total definitions in DB).`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
