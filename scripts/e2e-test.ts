// End-to-end test battery. Runs against an isolated SQLite database
// (prisma/test-e2e.db) so it never touches dev/prod data, then exercises the
// real game modules: minting, stats, burning, leveling, minigame routing,
// morphs, sandbox, bans, cosmetics, clans, and every renderer.
//
//   npm run test:e2e
//
// Exits non-zero if any check fails.
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

const TEST_DB = path.join(process.cwd(), 'prisma', 'test-e2e.db');

async function main() {
  // Fresh, isolated database — env must be set BEFORE game modules load
  for (const f of [TEST_DB, `${TEST_DB}-journal`]) if (fs.existsSync(f)) fs.unlinkSync(f);
  process.env.DATABASE_URL = 'file:./test-e2e.db';
  execSync('npx prisma db push --skip-generate', { stdio: 'ignore', env: { ...process.env } });

  const { prisma, ensureUser } = await import('../src/lib/db');
  const { mintCard } = await import('../src/lib/mint');
  const { computeStats, styleGrade, vanityGrade } = await import('../src/lib/stats');
  const { burnValue } = await import('../src/lib/burn');
  const { applyLevelUp, resolveMinigame, trainingCost } = await import('../src/lib/minigames');
  const { morphLabel, parseMorph, rollMorph } = await import('../src/lib/morph');
  const { renderCard, renderDropRow } = await import('../src/lib/render');
  const { renderProfile } = await import('../src/lib/profileRender');
  const { banUser, isBanned, unbanUser } = await import('../src/lib/settings');
  const { enterSandbox, exitSandbox, isSandbox, setSandboxEligibility } = await import('../src/lib/sandbox');
  const { allBanners, allDyes, allFrames } = await import('../src/lib/cosmetics');
  const { GAME } = await import('../src/lib/constants');

  let passed = 0;
  let failed = 0;
  const check = (name: string, ok: boolean, extra = '') => {
    if (ok) {
      passed++;
      console.log(`  ✅ ${name}`);
    } else {
      failed++;
      console.log(`  ❌ ${name}${extra ? ` — ${extra}` : ''}`);
    }
  };

  console.log('— data & minting');
  const characters = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'data', 'characters.json'), 'utf-8'));
  check('character registry has 200+ entries, unique slugs', characters.length >= 200 && new Set(characters.map((c: { slug: string }) => c.slug)).size === characters.length);
  for (const c of characters.slice(0, 30)) await prisma.cardDefinition.create({ data: c });

  const alice = await ensureUser('100000000000000001');
  const bob = await ensureUser('100000000000000002');
  const def = await prisma.cardDefinition.findFirstOrThrow();
  const card1 = await prisma.$transaction((tx) => mintCard(tx, def.id, alice.id, 1500));
  const card2 = await prisma.$transaction((tx) => mintCard(tx, def.id, bob.id));
  check('versions increment per character', card1.printNumber === 1 && card2.printNumber === 2);
  check('card codes unique', card1.code !== card2.code);
  check('condition rolled at mint', ['damaged', 'poor', 'good', 'excellent', 'mint'].includes(card1.condition));
  check('claim speed stored for grabs, null for pulls', card1.claimMs === 1500 && card2.claimMs === null);

  console.log('— stats engine');
  check('vanity tiers (v1=S, v50=A, v2000=F)', vanityGrade(1) === 'S' && vanityGrade(50) === 'A' && vanityGrade(2000) === 'F');
  const mk = (over: object) =>
    computeStats({ code: 'TEST01', printNumber: 1, condition: 'mint', claimMs: 1000, durability: 100, level: 1, definition: { rarity: 'ur' }, ...over });
  check('leveling raises ATK', mk({ level: 10 }).atk > mk({}).atk);
  check('injured card gets Wellness F', mk({ durability: 0 }).wellness === 'F' && mk({}).wellness === 'S');
  check('style: premium frame + dye = S, bare = F', styleGrade('celestial-halo', 'crimson') === 'S' && styleGrade(null, null) === 'F');

  console.log('— economy math');
  check('burn values (rarity × condition × morph)', burnValue('ur', 'mint') === 3750 && burnValue('c', 'damaged') === 25 && burnValue('c', 'good', '137:mono') === 150);
  check('training cost scales with level', trainingCost(1) === 100 && trainingCost(9) === 900);

  console.log('— race-safety guards');
  const drop = await prisma.drop.create({
    data: { guildId: 'g1', channelId: 'ch1', expiresAt: new Date(Date.now() + 60_000), items: { create: [{ slot: 0, definitionId: def.id }] } },
  });
  const item = await prisma.dropItem.findFirstOrThrow({ where: { dropId: drop.id } });
  const claimA = await prisma.dropItem.updateMany({ where: { id: item.id, claimedById: null }, data: { claimedById: alice.id } });
  const claimB = await prisma.dropItem.updateMany({ where: { id: item.id, claimedById: null }, data: { claimedById: bob.id } });
  check('drop claim: exactly one winner', claimA.count === 1 && claimB.count === 0);
  const theft = await prisma.card.updateMany({ where: { code: card1.code, ownerId: bob.id }, data: { ownerId: bob.id } });
  check('trade guard rejects non-owner', theft.count === 0);
  const up1 = await applyLevelUp(card1.code, alice.id, 1);
  const up2 = await applyLevelUp(card1.code, alice.id, 1);
  check('level-up applies exactly once per level', up1 && !up2);

  console.log('— minigame routing (data-driven)');
  check('Neon Ronin override → reflex', resolveMinigame({ slug: 'x', series: 'Neon Ronin', rarity: 'c' }).id === 'reflex');
  check('default → sequence', resolveMinigame({ slug: 'y', series: 'Other', rarity: 'c' }).id === 'sequence');

  console.log('— morphs');
  const parsed = parseMorph('137:mono');
  check('morph parse + label', parsed.hue === 137 && parsed.abnormality === 'mono' && morphLabel('137:mono').includes('Black & White'));
  let sawMorph = false;
  let sawNormal = false;
  for (let i = 0; i < 3000; i++) (rollMorph() ? (sawMorph = true) : (sawNormal = true));
  check('morph roll: rare but occurs', sawMorph && sawNormal);

  console.log('— sandbox realm isolation');
  check('non-eligible users cannot enter', (await enterSandbox(bob.id)) === 'not-eligible');
  await setSandboxEligibility(alice.id, true);
  check('eligibility alone is not active', !(await isSandbox(alice.id)));

  // Capture real state, enter, gain stuff, exit — nothing may transfer
  const realBefore = await prisma.user.findUniqueOrThrow({ where: { id: alice.id } });
  check('enter sandbox', (await enterSandbox(alice.id)) === 'ok' && (await isSandbox(alice.id)));
  await prisma.user.update({ where: { id: alice.id }, data: { tickets: { increment: 999 }, gems: { increment: 99 } } });
  const defBefore = await prisma.cardDefinition.findUniqueOrThrow({ where: { id: def.id } });
  const sandboxCard = await prisma.$transaction((tx) => mintCard(tx, def.id, alice.id, undefined, true));
  const defAfter = await prisma.cardDefinition.findUniqueOrThrow({ where: { id: def.id } });
  check('sandbox mints are tagged + peek versions (no real counter burn)', sandboxCard.sandboxed && defAfter.totalPrints === defBefore.totalPrints);
  await prisma.userBanner.create({ data: { userId: alice.id, bannerSlug: 'sakura-skies' } });

  const exit = await exitSandbox(alice.id);
  const realAfter = await prisma.user.findUniqueOrThrow({ where: { id: alice.id } });
  const cardGone = (await prisma.card.findUnique({ where: { code: sandboxCard.code } })) === null;
  const bannerGone = (await prisma.userBanner.findUnique({ where: { userId_bannerSlug: { userId: alice.id, bannerSlug: 'sakura-skies' } } })) === null;
  check(
    'exit wipes sandbox gains and restores real state',
    exit !== 'not-active' &&
      exit.removedCards >= 1 &&
      cardGone &&
      bannerGone &&
      realAfter.tickets === realBefore.tickets &&
      realAfter.gems === realBefore.gems &&
      !(await isSandbox(alice.id)),
  );
  check('revoking eligibility force-exits', ((await enterSandbox(alice.id)) === 'ok', await setSandboxEligibility(alice.id, false), !(await isSandbox(alice.id))));

  console.log('— bans');
  await banUser(bob.id, 'test');
  const bannedNow = await isBanned(bob.id);
  await unbanUser(bob.id);
  check('ban → unban round trip', bannedNow && !(await isBanned(bob.id)));

  console.log('— cosmetics & clans');
  check('registries load (frames/dyes/banners)', allFrames().length >= 8 && allDyes().length >= 8 && allBanners().length >= 6);
  await prisma.userBanner.create({ data: { userId: alice.id, bannerSlug: 'void-dream' } });
  let duplicateBlocked = false;
  try {
    await prisma.userBanner.create({ data: { userId: alice.id, bannerSlug: 'void-dream' } });
  } catch {
    duplicateBlocked = true;
  }
  check('banner ownership is unique per user', duplicateBlocked);
  const clan = await prisma.clan.create({ data: { name: 'Testers', leaderId: alice.id } });
  await prisma.clanMember.create({ data: { userId: alice.id, clanId: clan.id } });
  await prisma.clan.update({ where: { id: clan.id }, data: { warPoints: { increment: GAME.clanWarPointsWin } } });
  check('clan war points accrue', (await prisma.clan.findUniqueOrThrow({ where: { id: clan.id } })).warPoints === GAME.clanWarPointsWin);

  console.log('— renderers');
  const base = { slug: def.slug, name: def.name, series: def.series, rarity: def.rarity, printNumber: 1, condition: 'mint' };
  const outDir = path.join(process.cwd(), 'render-test');
  fs.mkdirSync(outDir, { recursive: true });
  const renders: [string, Buffer][] = [
    ['e2e-normal.png', await renderCard(base)],
    ['e2e-morph.png', await renderCard({ ...base, morph: '137:invert' })],
    ['e2e-cosmetics.png', await renderCard({ ...base, frameSlug: 'royal-gilded', dyeSlug: 'crimson', level: 5 })],
    ['e2e-drop.png', await renderDropRow([base, { ...base, morph: '200:mono' }, base])],
    [
      'e2e-profile.png',
      await renderProfile({
        userId: alice.id,
        username: 'TestUser',
        avatarUrl: 'not-a-real-url',
        bannerSlug: 'void-dream',
        tickets: 12,
        dust: 450,
        gems: 7,
        cardCount: 2,
        clanName: 'Testers',
        showcase: { ...base, morph: '137' },
      }),
    ],
  ];
  for (const [name, buffer] of renders) fs.writeFileSync(path.join(outDir, name), buffer);
  check('all five renderers produce real PNGs', renders.every(([, b]) => b.length > 10_000));
  check('morph render differs from normal', !renders[0][1].equals(renders[1][1]));

  console.log(failed === 0 ? `\nALL ${passed} CHECKS PASSED ✅` : `\n${failed} FAILED / ${passed} passed ❌`);
  await prisma.$disconnect();
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
