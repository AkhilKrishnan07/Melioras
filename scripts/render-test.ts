// Smoke test for the card renderer — writes sample images to ./render-test/
// so you can preview card art without running the bot. `npm run render:test`
import * as fs from 'fs';
import * as path from 'path';
import { renderCard, renderDropRow } from '../src/lib/render';
import { renderDyeSwatchGrid, SwatchInput } from '../src/lib/dyeSwatch';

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

  // Standalone dye swatches: every pattern, two mystics, and the same dye
  // twice (last pair) — the duplicates must look identical (determinism check).
  const twin: SwatchInput = { color: '#3ecf6e', pattern: 'stripes', mystic: false, name: 'Twin Test', id: 99 };
  const dyeSamples: SwatchInput[] = [
    { color: '#e8433e', pattern: 'solid', mystic: false, name: 'Burning Ember' },
    { color: '#3e8fe8', pattern: 'gradient', mystic: false, name: 'Deep Tide' },
    { color: '#3ecf6e', pattern: 'stripes', mystic: false, name: 'Wild Fern' },
    { color: '#e8b83e', pattern: 'speckle', mystic: false, name: 'Gilded Quartz' },
    { color: '#9c3ee8', pattern: 'glow', mystic: false, name: 'Lucid Halo' },
    { color: '#e83ea9', pattern: 'dual', mystic: false, name: 'Twilight Bloom' },
    { color: '#a55ce8', pattern: 'mystic', mystic: true, name: 'Shadow Nova ✦' },
    { color: '#5ce8d5', pattern: 'mystic', mystic: true, name: 'Dawn Aurora ✦' },
    twin,
    twin,
  ];
  fs.writeFileSync(path.join(outDir, 'dyes.png'), await renderDyeSwatchGrid(dyeSamples, 5));
  console.log(`Wrote sample renders to ${outDir}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
