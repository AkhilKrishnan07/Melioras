// DB side of the importer: upsert a Character grouping row + one CardDefinition
// per chosen rarity variant, so a freshly imported character is live in the
// pool immediately (no `npm run db:seed` needed). Kept separate from
// characterImport.ts so THAT module stays DB-free for the CLI. Interactive
// callers (Discord /import flow, admin site) call commitCharacter() to write
// art + data/characters.json, then registerCharacterInDb() to mint the rows.
import { CommitCharacterInput, normalizeRarities, VariantResult, variantSlug } from './characterImport';
import { prisma } from './db';

export interface RegisterResult {
  characterId: number;
  variants: VariantResult[];
}

export async function registerCharacterInDb(input: CommitCharacterInput): Promise<RegisterResult> {
  const rarities = normalizeRarities(input.rarities);
  const shared = {
    name: input.name,
    series: input.series,
    sourceUrl: input.sourceUrl ?? null,
    seriesUrl: input.seriesUrl ?? null,
    malId: input.malId ?? null,
    anilistId: input.anilistId ?? null,
  };
  const character = await prisma.character.upsert({
    where: { slug: input.slug },
    update: shared,
    create: { slug: input.slug, ...shared },
  });

  const variants: VariantResult[] = [];
  for (let i = 0; i < rarities.length; i++) {
    const rarity = rarities[i];
    const slug = variantSlug(input.slug, rarity, i === 0);
    const prior = await prisma.cardDefinition.findUnique({ where: { slug } });
    await prisma.cardDefinition.upsert({
      where: { slug },
      update: { name: input.name, series: input.series, rarity, edition: 1, characterId: character.id },
      create: { slug, name: input.name, series: input.series, rarity, edition: 1, characterId: character.id },
    });
    variants.push({ slug, rarity, isNew: !prior });
  }
  return { characterId: character.id, variants };
}
