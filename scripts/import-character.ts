// CLI to import a real anime/manga/manhwa/manhua character into the card pool.
//
//   npm run import:character -- "Levi Ackerman" "Attack on Titan"
//   npm run import:character -- "Gojo Satoru" "Jujutsu Kaisen" --rarity ur --frame celestial-halo
//   npm run import:character -- "Sung Jinwoo" "Solo Leveling" --rarity ur --slug jinwoo --seed
//
// Flags:
//   --rarity <c|r|sr|ssr|ur>   rarity for the new definition (default: r)
//   --frame  <frame-slug>      render the preview with this cosmetic frame
//   --slug   <slug>            override the auto-generated slug
//   --source <anime|manga|games|movies|wiki>  where to search (default: anime)
//   --seed                     run the DB seed after importing (mints the definition)
//   --no-preview               skip writing the preview PNG
//
// After import, art lives at assets/cards/<slug>.<ext> and the character is in
// data/characters.json. Run `npm run db:seed` (or pass --seed) so it can drop.
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { importCharacter } from '../src/lib/characterImport';
import { importSourceLabel, ImportSourceKey, isImportSourceKey, IMPORT_SOURCES } from '../src/lib/importSources';
import { allFrames } from '../src/lib/cosmetics';
import { renderCard } from '../src/lib/render';

interface Args {
  positional: string[];
  rarity?: string;
  frame?: string;
  slug?: string;
  source?: ImportSourceKey;
  seed: boolean;
  preview: boolean;
}

function parseArgs(argv: string[]): Args {
  const out: Args = { positional: [], seed: false, preview: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case '--rarity': out.rarity = argv[++i]; break;
      case '--frame': out.frame = argv[++i]; break;
      case '--slug': out.slug = argv[++i]; break;
      case '--source': {
        const v = (argv[++i] ?? '').toLowerCase();
        if (!isImportSourceKey(v)) throw new Error(`Unknown source "${v}". Options: ${IMPORT_SOURCES.map((s) => s.key).join(', ')}`);
        out.source = v;
        break;
      }
      case '--seed': out.seed = true; break;
      case '--no-preview': out.preview = false; break;
      default:
        if (a.startsWith('--')) throw new Error(`Unknown flag: ${a}`);
        out.positional.push(a);
    }
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const [character, series] = args.positional;
  if (!character || !series) {
    console.error('Usage: npm run import:character -- "<character>" "<series>" [--rarity r] [--frame slug] [--slug s] [--source anime|manga|games|movies|wiki] [--seed]');
    process.exit(1);
  }

  if (args.frame && !allFrames().some((f) => f.slug === args.frame)) {
    throw new Error(`Unknown frame "${args.frame}". Options: ${allFrames().map((f) => f.slug).join(', ')}`);
  }

  console.log(`Searching ${importSourceLabel(args.source ?? 'anime')} for "${character}" (${series})…`);
  const r = await importCharacter({ character, series, rarity: args.rarity, slug: args.slug, source: args.source });

  console.log('');
  console.log(`✓ ${r.isNewCharacter ? 'Added' : 'Updated'}: ${r.seed.name}${r.nativeName ? ` (${r.nativeName})` : ''}`);
  console.log(`  slug     ${r.seed.slug}`);
  console.log(`  series   ${r.seed.series}  [AniList matched: ${r.matchedSeries}]`);
  console.log(`  rarity   ${r.seed.rarity.toUpperCase()}`);
  console.log(`  art      ${path.relative(process.cwd(), r.imagePath)}`);
  if (r.sourceUrl) console.log(`  source   ${r.sourceUrl}`);
  if (r.seriesUrl) console.log(`  series#  ${r.seriesUrl}`);
  if (r.description) {
    const blurb = r.description.split('\n')[0].slice(0, 240);
    console.log(`  bio      ${blurb}${r.description.length > blurb.length ? '…' : ''}`);
  }

  if (args.preview) {
    const outDir = path.join(process.cwd(), 'render-test');
    fs.mkdirSync(outDir, { recursive: true });
    const png = await renderCard({
      slug: r.seed.slug,
      name: r.seed.name,
      series: r.seed.series,
      rarity: r.seed.rarity,
      printNumber: 1,
      condition: 'mint',
      frameSlug: args.frame ?? null,
    });
    const out = path.join(outDir, `import-${r.seed.slug}.png`);
    fs.writeFileSync(out, png);
    console.log(`  preview  ${path.relative(process.cwd(), out)}`);
  }

  if (args.seed) {
    console.log('\nSeeding database…');
    execFileSync('npm', ['run', 'db:seed'], { stdio: 'inherit', shell: process.platform === 'win32' });
  } else {
    console.log('\nRun `npm run db:seed` to mint the definition so it can drop.');
  }
}

main().catch((err) => {
  console.error(`\n✗ ${err instanceof Error ? err.message : err}`);
  process.exit(1);
});
