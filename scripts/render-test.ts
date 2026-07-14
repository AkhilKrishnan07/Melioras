// Smoke test for the card renderer — writes sample images to ./render-test/
// so you can preview card art without running the bot. `npm run render:test`
import * as fs from 'fs';
import * as path from 'path';
import { renderCard, renderDropRow } from '../src/lib/render';

async function main() {
  const outDir = path.join(process.cwd(), 'render-test');
  fs.mkdirSync(outDir, { recursive: true });

  const samples = [
    { slug: 'aria-celeste', name: 'Aria Celeste', series: 'Starfall Academy', rarity: 'ur', printNumber: 1, condition: 'mint', frameSlug: 'celestial-halo' },
    { slug: 'rex-nakamura', name: 'Rex Nakamura', series: 'Neon Ronin', rarity: 'sr', printNumber: 42, condition: 'good', dye: { color: '#3ecf6e', pattern: 'stripes', mystic: false } },
    { slug: 'mocha', name: 'Mocha', series: 'Café Nebula', rarity: 'c', printNumber: 1337, condition: 'damaged', dye: { color: '#a55ce8', pattern: 'mystic', mystic: true } },
  ];

  fs.writeFileSync(path.join(outDir, 'single.png'), await renderCard(samples[0]));
  fs.writeFileSync(path.join(outDir, 'drop.png'), await renderDropRow(samples));
  console.log(`Wrote sample renders to ${outDir}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
