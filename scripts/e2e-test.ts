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
  const { recordCardEvent } = await import('../src/lib/cardHistory');
  const { banUser, isBanned, unbanUser } = await import('../src/lib/settings');
  const { enterSandbox, exitSandbox, isSandbox, setSandboxEligibility } = await import('../src/lib/sandbox');
  const { allBanners, allFrames } = await import('../src/lib/cosmetics');
  const { GAME } = await import('../src/lib/constants');
  const { createTradeSession, executeTradeSession } = await import('../src/lib/tradeSession');
  const { computeAltFlags } = await import('../src/lib/altDetection');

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
  check('character registry has 150+ entries, unique slugs', characters.length >= 150 && new Set(characters.map((c: { slug: string }) => c.slug)).size === characters.length);
  for (const c of characters.slice(0, 30)) {
    const v = c.variants?.[0] ?? { rarity: c.rarity, slug: c.slug, edition: 1 };
    await prisma.cardDefinition.create({ data: { slug: v.slug, name: c.name, series: c.series, rarity: v.rarity, edition: v.edition ?? 1 } });
  }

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

  console.log('— card history (provenance)');
  const historyCard = await prisma.$transaction((tx) => mintCard(tx, def.id, alice.id, 900, false, 'grab'));
  const originEvents = await prisma.cardEvent.findMany({ where: { cardId: historyCard.id } });
  check(
    'mint records exactly one origin event with correct reason/fields',
    originEvents.length === 1 &&
      originEvents[0].reason === 'grab' &&
      originEvents[0].fromUserId === null &&
      originEvents[0].toUserId === alice.id,
  );
  await prisma.$transaction((tx) => recordCardEvent(tx, historyCard.id, bob.id, 'trade', alice.id));
  const afterTrade = await prisma.cardEvent.findMany({ where: { cardId: historyCard.id }, orderBy: { createdAt: 'asc' } });
  check(
    'trade appends a second event, origin preserved, order correct',
    afterTrade.length === 2 &&
      afterTrade[0].reason === 'grab' &&
      afterTrade[1].reason === 'trade' &&
      afterTrade[1].fromUserId === alice.id &&
      afterTrade[1].toUserId === bob.id,
  );

  console.log('— flexible trade system (build-your-offer)');
  const tradeDef = await prisma.cardDefinition.findFirstOrThrow({ where: { id: { not: def.id } } });
  const aliceTradeCard = await prisma.$transaction((tx) => mintCard(tx, tradeDef.id, alice.id));
  const bobTradeCard = await prisma.$transaction((tx) => mintCard(tx, tradeDef.id, bob.id));
  // A second card of Bob's with a frame APPLIED, to verify the frame detaches on trade
  const bobFramedCard = await prisma.$transaction((tx) => mintCard(tx, tradeDef.id, bob.id));
  const appliedFrame = await prisma.userFrame.create({ data: { userId: bob.id, frameSlug: 'ember-crown', cardId: bobFramedCard.id } });
  const standaloneFrame = await prisma.userFrame.create({ data: { userId: bob.id, frameSlug: 'neon-circuit' } });
  await prisma.userBanner.create({ data: { userId: bob.id, bannerSlug: 'ember-throne' } });
  await prisma.user.update({ where: { id: bob.id }, data: { bannerSlug: 'ember-throne' } }); // equip it, to test auto-unequip on trade
  // Fund what each side is about to give away — a real balance check SHOULD
  // reject the whole trade otherwise, which is exactly the point of the
  // atomicity test further down; this section is testing the happy path.
  await prisma.user.update({ where: { id: alice.id }, data: { balance: { increment: 500 } } });
  await prisma.user.update({ where: { id: bob.id }, data: { tickets: { increment: 10 } } });

  const aliceBefore = await prisma.user.findUniqueOrThrow({ where: { id: alice.id } });
  const bobBefore = await prisma.user.findUniqueOrThrow({ where: { id: bob.id } });

  const happySession = await createTradeSession('guild1', 'chan1', alice.id, bob.id);
  await prisma.tradeItem.createMany({
    data: [
      { sessionId: happySession.id, side: 'initiator', kind: 'card', cardId: aliceTradeCard.id },
      { sessionId: happySession.id, side: 'initiator', kind: 'currency', currency: 'balance', amount: 200 },
      { sessionId: happySession.id, side: 'target', kind: 'card', cardId: bobTradeCard.id },
      { sessionId: happySession.id, side: 'target', kind: 'card', cardId: bobFramedCard.id },
      { sessionId: happySession.id, side: 'target', kind: 'frame', frameId: standaloneFrame.id },
      { sessionId: happySession.id, side: 'target', kind: 'banner', bannerSlug: 'ember-throne' },
      { sessionId: happySession.id, side: 'target', kind: 'currency', currency: 'tickets', amount: 3 },
    ],
  });
  await executeTradeSession(happySession.id);

  const happyResult = await prisma.tradeSession.findUniqueOrThrow({ where: { id: happySession.id } });
  const [aliceTradeCardAfter, bobTradeCardAfter, bobFramedCardAfter, standaloneFrameAfter, appliedFrameAfter, aliceAfter, bobAfter] = await Promise.all([
    prisma.card.findUniqueOrThrow({ where: { id: aliceTradeCard.id } }),
    prisma.card.findUniqueOrThrow({ where: { id: bobTradeCard.id } }),
    prisma.card.findUniqueOrThrow({ where: { id: bobFramedCard.id } }),
    prisma.userFrame.findUniqueOrThrow({ where: { id: standaloneFrame.id } }),
    prisma.userFrame.findUniqueOrThrow({ where: { id: appliedFrame.id } }),
    prisma.user.findUniqueOrThrow({ where: { id: alice.id } }),
    prisma.user.findUniqueOrThrow({ where: { id: bob.id } }),
  ]);
  const bannerNowAlice = await prisma.userBanner.findUnique({ where: { userId_bannerSlug: { userId: alice.id, bannerSlug: 'ember-throne' } } });
  const bannerGoneFromBob = await prisma.userBanner.findUnique({ where: { userId_bannerSlug: { userId: bob.id, bannerSlug: 'ember-throne' } } });

  check(
    'multi-item trade completes and swaps both cards',
    happyResult.status === 'completed' && aliceTradeCardAfter.ownerId === bob.id && bobTradeCardAfter.ownerId === alice.id,
  );
  check(
    'currency moves both directions correctly',
    aliceAfter.balance === aliceBefore.balance - 200 &&
      bobAfter.balance === bobBefore.balance + 200 &&
      aliceAfter.tickets === aliceBefore.tickets + 3 &&
      bobAfter.tickets === bobBefore.tickets - 3,
  );
  check('standalone frame transfers ownership', standaloneFrameAfter.userId === alice.id && standaloneFrameAfter.cardId === null);
  check(
    "frame APPLIED to a traded card detaches back to the giver's inventory",
    bobFramedCardAfter.ownerId === alice.id && appliedFrameAfter.userId === bob.id && appliedFrameAfter.cardId === null,
  );
  check(
    'banner transfers and auto-unequips from the giver',
    bannerNowAlice !== null && bannerGoneFromBob === null && bobAfter.bannerSlug === null,
  );
  check('heuristic point values were recorded on the session', happyResult.initiatorValue > 0 && happyResult.targetValue > 0);
  const tradeCardEvents = await prisma.cardEvent.findMany({ where: { cardId: { in: [aliceTradeCard.id, bobTradeCard.id] }, reason: 'trade' } });
  check('both traded cards get a trade CardEvent', tradeCardEvents.length === 2);

  // Idempotency: if the double-approve race calls execute twice, the already-
  // completed guard must make the second call a harmless no-op (no double swap).
  const aliceBalMid = (await prisma.user.findUniqueOrThrow({ where: { id: alice.id } })).balance;
  await executeTradeSession(happySession.id);
  const aliceBalAfterReexec = (await prisma.user.findUniqueOrThrow({ where: { id: alice.id } })).balance;
  const stillOneEvent = await prisma.cardEvent.count({ where: { cardId: aliceTradeCard.id, reason: 'trade' } });
  check('re-executing a completed trade is a no-op (no double swap)', aliceBalAfterReexec === aliceBalMid && stillOneEvent === 1);

  // Atomicity: if a card was traded away by a concurrent process before
  // execution, the WHOLE session must fail — nothing else partially applies.
  const carol = await ensureUser('100000000000000003');
  const dave = await ensureUser('100000000000000004');
  const carolCard = await prisma.$transaction((tx) => mintCard(tx, tradeDef.id, carol.id));
  const daveCard = await prisma.$transaction((tx) => mintCard(tx, tradeDef.id, dave.id));
  const raceSession = await createTradeSession('guild1', 'chan1', carol.id, dave.id);
  await prisma.tradeItem.createMany({
    data: [
      { sessionId: raceSession.id, side: 'initiator', kind: 'card', cardId: carolCard.id },
      { sessionId: raceSession.id, side: 'initiator', kind: 'currency', currency: 'balance', amount: 100 },
      { sessionId: raceSession.id, side: 'target', kind: 'card', cardId: daveCard.id },
    ],
  });
  // Simulate a race: carol's card gets traded away through another channel first
  await prisma.card.update({ where: { id: carolCard.id }, data: { ownerId: dave.id } });
  const carolBalanceBefore = (await prisma.user.findUniqueOrThrow({ where: { id: carol.id } })).balance;
  await executeTradeSession(raceSession.id);
  const raceResult = await prisma.tradeSession.findUniqueOrThrow({ where: { id: raceSession.id } });
  const daveCardAfterRace = await prisma.card.findUniqueOrThrow({ where: { id: daveCard.id } });
  const carolBalanceAfter = (await prisma.user.findUniqueOrThrow({ where: { id: carol.id } })).balance;
  check(
    'execution is all-or-nothing: a stolen card fails the WHOLE session',
    raceResult.status === 'failed' && daveCardAfterRace.ownerId === dave.id && carolBalanceAfter === carolBalanceBefore,
  );

  // Sandbox is re-checked at EXECUTION time, not just at session creation
  const erin = await ensureUser('100000000000000005');
  const frank = await ensureUser('100000000000000006');
  const erinCard = await prisma.$transaction((tx) => mintCard(tx, tradeDef.id, erin.id));
  const sandboxRaceSession = await createTradeSession('guild1', 'chan1', erin.id, frank.id);
  await prisma.tradeItem.create({ data: { sessionId: sandboxRaceSession.id, side: 'initiator', kind: 'card', cardId: erinCard.id } });
  await setSandboxEligibility(erin.id, true);
  await enterSandbox(erin.id);
  await executeTradeSession(sandboxRaceSession.id);
  const sandboxRaceResult = await prisma.tradeSession.findUniqueOrThrow({ where: { id: sandboxRaceSession.id } });
  const erinCardAfter = await prisma.card.findUniqueOrThrow({ where: { id: erinCard.id } });
  check(
    'sandbox is re-checked at execution time even if entered after session creation',
    sandboxRaceResult.status === 'failed' && erinCardAfter.ownerId === erin.id,
  );
  await exitSandbox(erin.id);

  console.log('— alt-account detection (heuristic)');
  const whale = await ensureUser('200000000000000001');
  const farmAccount = await ensureUser('200000000000000002');
  // A repeated, heavily one-way flow: farmAccount keeps giving whale big value, gets ~nothing back
  for (let i = 0; i < 3; i++) {
    const s = await createTradeSession('guild1', 'chan1', farmAccount.id, whale.id);
    await prisma.tradeItem.create({ data: { sessionId: s.id, side: 'initiator', kind: 'currency', currency: 'gems', amount: 50 } });
    await prisma.user.update({ where: { id: farmAccount.id }, data: { gems: { increment: 50 } } }); // fund it first
    await executeTradeSession(s.id);
  }
  const flags = await computeAltFlags();
  const lopsided = flags.find((f) => f.type === 'lopsided_pair' && f.primaryUserId === farmAccount.id && f.relatedUserIds.includes(whale.id));
  check('lopsided one-way giving is flagged', lopsided !== undefined && lopsided.tradeCount >= 3);

  // Fan-in: several distinct senders each lopsidedly feeding one receiver
  const collector = await ensureUser('200000000000000010');
  for (let i = 0; i < 4; i++) {
    const senderId = `20000000000000002${i}`;
    const sender = await ensureUser(senderId);
    await prisma.user.update({ where: { id: sender.id }, data: { gems: { increment: 50 } } });
    const s = await createTradeSession('guild1', 'chan1', sender.id, collector.id);
    await prisma.tradeItem.create({ data: { sessionId: s.id, side: 'initiator', kind: 'currency', currency: 'gems', amount: 50 } });
    await executeTradeSession(s.id);
  }
  const flagsAfterFanIn = await computeAltFlags();
  const fanIn = flagsAfterFanIn.find((f) => f.type === 'fan_in' && f.primaryUserId === collector.id);
  check('fan-in from multiple accounts into one receiver is flagged', fanIn !== undefined && fanIn.relatedUserIds.length >= 4);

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

  console.log('— dyes (Karuta-style random rolls)');
  const { generateDye } = await import('../src/lib/dyeGen');
  const patternsSeen = new Set<string>();
  let mysticSeen = 0;
  const colorsSeen = new Set<string>();
  let allValidHex = true;
  for (let i = 0; i < 2000; i++) {
    const d = generateDye();
    patternsSeen.add(d.pattern);
    colorsSeen.add(d.color);
    if (d.mystic) mysticSeen++;
    if (d.mystic && d.pattern !== 'mystic') throw new Error('mystic dye must use mystic pattern');
    // Must be a strict 6-digit hex color usable directly as a Discord embed color
    // (a malformed hslToHex output previously produced longer/negative digits
    // that passed uniqueness checks but crashed EmbedBuilder.setColor in prod)
    if (!/^#[0-9a-f]{6}$/i.test(d.color)) allValidHex = false;
    else {
      const n = Number.parseInt(d.color.slice(1), 16);
      if (n < 0 || n > 0xffffff) allValidHex = false;
    }
  }
  check('dyes roll varied colors (nearly all unique)', colorsSeen.size > 1900);
  // Seeded generation is deterministic — the simulator regenerates whole
  // batches from a stored seed, so identical seeds MUST yield identical dyes.
  const { mulberry32 } = await import('../src/lib/render');
  const rollBatch = (seed: number) => {
    const rand = mulberry32(seed);
    return Array.from({ length: 50 }, () => generateDye(rand));
  };
  check(
    'seeded dye generation is deterministic (same seed → same 50 dyes)',
    JSON.stringify(rollBatch(42)) === JSON.stringify(rollBatch(42)),
  );
  // Standalone swatch renderer produces a valid PNG for every pattern
  const { renderDyeSwatch } = await import('../src/lib/dyeSwatch');
  let allSwatchesRender = true;
  for (const pattern of ['solid', 'gradient', 'stripes', 'speckle', 'glow', 'dual', 'mystic']) {
    const buf = await renderDyeSwatch({ color: '#3ecf6e', pattern, mystic: pattern === 'mystic' });
    // PNG magic bytes: 0x89 'P' 'N' 'G'
    if (buf.length < 100 || buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) allSwatchesRender = false;
  }
  check('dye swatch renders a valid PNG for every pattern', allSwatchesRender);
  const swatchOnce = await renderDyeSwatch({ color: '#a55ce8', pattern: 'speckle', mystic: false, name: 'Det Test', id: 7 });
  const swatchTwice = await renderDyeSwatch({ color: '#a55ce8', pattern: 'speckle', mystic: false, name: 'Det Test', id: 7 });
  check('dye swatch render is deterministic (same dye → identical PNG)', swatchOnce.equals(swatchTwice));
  check('dyes roll multiple patterns', patternsSeen.size >= 4);
  check('mystic dye is rare but occurs (~1%)', mysticSeen > 2 && mysticSeen < 80);
  check('every rolled color is a valid 6-digit hex in Discord embed color range', allValidHex);
  // A dye applied to a card follows the card when it changes owners
  const dyeCard = await prisma.$transaction((tx) => mintCard(tx, tradeDef.id, alice.id));
  const dyeItem = await prisma.dye.create({ data: { ownerId: alice.id, color: '#3ecf6e', pattern: 'stripes', mystic: false, name: 'Test Dye', cardId: dyeCard.id } });
  await prisma.card.update({ where: { id: dyeCard.id }, data: { ownerId: bob.id } });
  await prisma.dye.updateMany({ where: { cardId: dyeCard.id }, data: { ownerId: bob.id } });
  const dyeAfterMove = await prisma.dye.findUniqueOrThrow({ where: { id: dyeItem.id } });
  check('applied dye can follow its card to a new owner', dyeAfterMove.ownerId === bob.id && dyeAfterMove.cardId === dyeCard.id);
  // Deleting a card returns its dye to inventory (onDelete: SetNull), not an FK error
  await prisma.card.delete({ where: { id: dyeCard.id } });
  const dyeAfterBurn = await prisma.dye.findUniqueOrThrow({ where: { id: dyeItem.id } });
  check('burning a dyed card returns the dye to inventory (no FK break)', dyeAfterBurn.cardId === null);
  check('a dye raises the Style grade', styleGrade(null, true) === 'C' && styleGrade(null, false) === 'F');

  console.log('— dye shop (/dye buy)');
  const { buyDye } = await import('../src/lib/dyeShop');
  const shopper = await ensureUser('400000000000000001');
  await prisma.user.update({ where: { id: shopper.id }, data: { gems: GAME.dyeCostGems + 2 } });
  const buyOk = await buyDye(shopper.id);
  const shopperAfterBuy = await prisma.user.findUniqueOrThrow({ where: { id: shopper.id } });
  check(
    'buy decrements gems and reports the correct remaining balance',
    buyOk.ok && shopperAfterBuy.gems === 2 && buyOk.gemsLeft === 2 && buyOk.dye.ownerId === shopper.id && !buyOk.dye.sandboxed,
  );
  // Now down to 2 gems (< cost) — the conditional guard must refuse without minting
  const dyesBeforePoorBuy = await prisma.dye.count({ where: { ownerId: shopper.id } });
  const buyPoor = await buyDye(shopper.id);
  const shopperAfterPoorBuy = await prisma.user.findUniqueOrThrow({ where: { id: shopper.id } });
  check(
    'insufficient gems: refused, no gems taken, no dye minted',
    !buyPoor.ok &&
      buyPoor.reason === 'no-gems' &&
      (await prisma.dye.count({ where: { ownerId: shopper.id } })) === dyesBeforePoorBuy &&
      shopperAfterPoorBuy.gems === 2,
  );
  // Sandbox buys are allowed but tagged, and exit rolls back both dye and gems
  const sandShopper = await ensureUser('400000000000000002');
  await prisma.user.update({ where: { id: sandShopper.id }, data: { gems: 10 } });
  await setSandboxEligibility(sandShopper.id, true);
  await enterSandbox(sandShopper.id);
  const sandBuy = await buyDye(sandShopper.id);
  check('sandbox buy mints a sandboxed-tagged dye and spends sandbox gems', sandBuy.ok && sandBuy.dye.sandboxed && sandBuy.gemsLeft === 10 - GAME.dyeCostGems);
  await exitSandbox(sandShopper.id);
  const sandDyeGone = sandBuy.ok && (await prisma.dye.findUnique({ where: { id: sandBuy.dye.id } })) === null;
  const sandShopperAfterExit = await prisma.user.findUniqueOrThrow({ where: { id: sandShopper.id } });
  check('exiting the sandbox deletes the dye and restores the gem snapshot', sandDyeGone && sandShopperAfterExit.gems === 10);
  await setSandboxEligibility(sandShopper.id, false);

  console.log('— dye simulator (/dye simulate)');
  const { buildSimPage, buildSimSummary, simulateDyes } = await import('../src/lib/dyeSim');
  const simSeed = 123456789;
  const batchA = simulateDyes(simSeed);
  const batchB = simulateDyes(simSeed);
  check(
    'simulateDyes: 100 rolls, same seed → deep-equal batches',
    batchA.length === 100 && JSON.stringify(batchA) === JSON.stringify(batchB),
  );
  check(
    'different seeds produce different batches',
    JSON.stringify(simulateDyes(simSeed + 1)) !== JSON.stringify(batchA),
  );
  const simDyesBefore = await prisma.dye.count();
  const summary = buildSimSummary(simSeed);
  const summaryJson = JSON.stringify(summary.components.map((r) => r.toJSON()));
  check(
    'sim summary: one embed + browse/again buttons carrying the seed',
    summary.embeds.length === 1 && summaryJson.includes(`dsim:${simSeed}:0`) && summaryJson.includes('dsim:new'),
  );
  const page0 = await buildSimPage(simSeed, 0);
  const pageLast = await buildSimPage(simSeed, 9);
  const page0Buttons = page0.components[0].components.map((b) => b.toJSON());
  const pageLastButtons = pageLast.components[0].components.map((b) => b.toJSON());
  const gridPng = page0.files[0]?.attachment as Buffer;
  check(
    'sim page: embed + swatch-grid PNG + nav buttons disabled at both bounds',
    page0.embeds.length === 1 &&
      gridPng.length > 100 &&
      gridPng[0] === 0x89 &&
      gridPng[1] === 0x50 &&
      page0Buttons[0].disabled === true &&
      page0Buttons[1].disabled !== true &&
      pageLastButtons[1].disabled === true &&
      JSON.stringify(page0Buttons).includes(`dsim:${simSeed}:s`),
  );
  check('simulation persists nothing to the database', (await prisma.dye.count()) === simDyesBefore);

  console.log('— list filters (universal filter/sort encoding)');
  const {
    cardOrderBy,
    cardWhere,
    DEFAULT_DYE_FILTER,
    DEFAULT_FILTER,
    decodeDyeFilter,
    decodeFilter,
    describeFilter,
    dyeOrderBy,
    dyeWhere,
    encodeDyeFilter,
    encodeFilter,
    parseFilterQuery,
  } = await import('../src/lib/listFilter');
  const { RARITIES } = await import('../src/lib/rarity');

  // cardOrderBy sorts by the rarity STRING — that is only correct because the
  // rarity codes happen to sort alphabetically in ladder order. If this guard
  // ever fails, listFilter.ts needs a numeric rank instead.
  const rarityKeys = Object.keys(RARITIES);
  check(
    'rarity codes sort alphabetically in ladder order (cardOrderBy relies on this)',
    JSON.stringify([...rarityKeys].sort()) === JSON.stringify(rarityKeys),
  );

  const fullFilter = {
    rarity: ['sr', 'ur'],
    q: 'rem',
    cond: ['excellent', 'mint'],
    minLevel: 5,
    morph: true,
    dyed: true,
    framed: true,
    sandbox: true,
    sort: 'level' as const,
    dir: 'asc' as const,
  };
  const rt = decodeFilter(encodeFilter(fullFilter));
  check(
    'CardFilter encode/decode round-trips every field',
    JSON.stringify(rt.rarity) === JSON.stringify(['sr', 'ur']) &&
      rt.q === 'rem' &&
      JSON.stringify(rt.cond) === JSON.stringify(['excellent', 'mint']) &&
      rt.minLevel === 5 &&
      rt.morph === true &&
      rt.dyed === true &&
      rt.framed === true &&
      rt.sandbox === true &&
      rt.sort === 'level' &&
      rt.dir === 'asc',
  );
  check(
    'default filter encodes to "" and ""/undefined/garbage decode to default',
    encodeFilter(DEFAULT_FILTER) === '' &&
      JSON.stringify(decodeFilter('')) === JSON.stringify(DEFAULT_FILTER) &&
      JSON.stringify(decodeFilter(undefined)) === JSON.stringify(DEFAULT_FILTER) &&
      JSON.stringify(decodeFilter('%%!!not-a-filter')) === JSON.stringify(DEFAULT_FILTER) &&
      JSON.stringify(decodeFilter('zz.99_1_x')) === JSON.stringify(DEFAULT_FILTER),
  );
  const dirtyQ = decodeFilter(encodeFilter({ ...DEFAULT_FILTER, q: 'a:b&c_d.e f' }));
  check('query strips ":" "&" "_" "." so the encoding never breaks customId routing', dirtyQ.q === 'abcde f');
  check('describeFilter: "" for default, populated otherwise', describeFilter(DEFAULT_FILTER) === '' && describeFilter(fullFilter).includes('SR/UR') && describeFilter(fullFilter).includes('Lv5+'));

  // Worst-case customId budget: every field maxed out must still fit Discord's
  // 100-char customId limit in the longest id shapes the collection view emits.
  const worstFilter = {
    rarity: ['c', 'r', 'sr', 'ssr', 'ur'],
    q: 'x'.repeat(20),
    cond: ['damaged', 'poor', 'good', 'excellent', 'mint'],
    minLevel: 999,
    morph: true,
    dyed: true,
    framed: true,
    sandbox: true,
    sort: 'rarity' as const,
    dir: 'asc' as const,
  };
  const worstEnc = encodeFilter(worstFilter);
  const worstSnowflake = '9'.repeat(19);
  check(
    'worst-case customIds stay under 100 chars and contain no ":" in the encoding',
    !worstEnc.includes(':') &&
      `col:${worstSnowflake}:99999:${worstEnc}`.length < 100 &&
      `col:${worstSnowflake}:m:r:${worstEnc}`.length < 100 &&
      `colm:${worstSnowflake}:${worstEnc}`.length < 100 &&
      `dyi:${worstSnowflake}:99999:${encodeDyeFilter({ patterns: ['solid', 'gradient', 'stripes', 'speckle', 'glow', 'dual', 'mystic'], mystic: true, sort: 'name', dir: 'asc' })}`.length < 100,
  );
  const squeezed = encodeFilter(worstFilter, 45);
  check('encodeFilter drops q first when a budget would overflow', squeezed.length <= 45 && !squeezed.includes('q.') && squeezed.includes('r.crsxu'));

  const webFilter = parseFilterQuery({ rarity: 'ur,sr', q: 'Re:m', cond: 'mint', minLevel: '5', morph: '1', sort: 'level', dir: 'asc' });
  check(
    'parseFilterQuery parses web query params (lists, flags, sanitized q)',
    JSON.stringify(webFilter.rarity) === JSON.stringify(['sr', 'ur']) &&
      webFilter.q === 'Rem' &&
      JSON.stringify(webFilter.cond) === JSON.stringify(['mint']) &&
      webFilter.minLevel === 5 &&
      webFilter.morph === true &&
      webFilter.dyed === undefined &&
      webFilter.sort === 'level' &&
      webFilter.dir === 'asc',
  );

  // cardWhere/cardOrderBy against real seeded cards
  const filtUser = await ensureUser('400000000000000001');
  const defFltUr = await prisma.cardDefinition.create({ data: { slug: 'flt-ur', name: 'Akira Filter', series: 'Filterverse', rarity: 'ur' } });
  const defFltC = await prisma.cardDefinition.create({ data: { slug: 'flt-c', name: 'Zumi Filter', series: 'Other Show', rarity: 'c' } });
  const defFltSr = await prisma.cardDefinition.create({ data: { slug: 'flt-sr', name: 'Mio Filter', series: 'Filterverse', rarity: 'sr' } });
  const fltUr = await prisma.$transaction((tx) => mintCard(tx, defFltUr.id, filtUser.id));
  const fltC = await prisma.$transaction((tx) => mintCard(tx, defFltC.id, filtUser.id));
  const fltSr = await prisma.$transaction((tx) => mintCard(tx, defFltSr.id, filtUser.id));
  // Pin the randomly-rolled fields so the assertions are deterministic
  await prisma.card.update({ where: { id: fltUr.id }, data: { level: 9, condition: 'mint', morph: '137' } });
  await prisma.card.update({ where: { id: fltC.id }, data: { level: 3, condition: 'damaged', morph: null } });
  await prisma.card.update({ where: { id: fltSr.id }, data: { level: 1, condition: 'good', morph: null } });
  await prisma.dye.create({ data: { ownerId: filtUser.id, color: '#112233', pattern: 'solid', mystic: false, name: 'Filter Dye', cardId: fltC.id } });
  await prisma.userFrame.create({ data: { userId: filtUser.id, frameSlug: 'ember-crown', cardId: fltSr.id } });

  const only = async (f: object) => prisma.card.findMany({ where: cardWhere(filtUser.id, { ...DEFAULT_FILTER, ...f }) });
  const idsOf = (cards: { id: number }[]) => cards.map((c) => c.id);
  const rarityHits = await only({ rarity: ['ur'] });
  check('cardWhere: rarity filter', rarityHits.length === 1 && rarityHits[0].id === fltUr.id);
  const seriesHits = await only({ q: 'Filterverse' });
  check('cardWhere: q matches series (both Filterverse cards)', seriesHits.length === 2 && !idsOf(seriesHits).includes(fltC.id));
  const nameHits = await only({ q: 'Zumi' });
  check('cardWhere: q matches name', nameHits.length === 1 && nameHits[0].id === fltC.id);
  const condHits = await only({ cond: ['mint'] });
  check('cardWhere: condition filter', condHits.length === 1 && condHits[0].id === fltUr.id);
  const levelHits = await only({ minLevel: 3 });
  check('cardWhere: minLevel filter', levelHits.length === 2 && !idsOf(levelHits).includes(fltSr.id));
  const morphHits = await only({ morph: true });
  check('cardWhere: morph-only', morphHits.length === 1 && morphHits[0].id === fltUr.id);
  const dyedHits = await only({ dyed: true });
  check('cardWhere: dyed-only', dyedHits.length === 1 && dyedHits[0].id === fltC.id);
  const framedHits = await only({ framed: true });
  check('cardWhere: framed-only', framedHits.length === 1 && framedHits[0].id === fltSr.id);
  const comboHits = await only({ rarity: ['sr', 'ur'], q: 'Filterverse', minLevel: 5 });
  check('cardWhere: filters combine (rarity + q + minLevel)', comboHits.length === 1 && comboHits[0].id === fltUr.id);

  const sortedBy = async (sort: 'date' | 'rarity' | 'level' | 'print' | 'name', dir: 'asc' | 'desc') =>
    idsOf(await prisma.card.findMany({ where: cardWhere(filtUser.id, DEFAULT_FILTER), orderBy: cardOrderBy({ ...DEFAULT_FILTER, sort, dir }) }));
  check('cardOrderBy: level desc', JSON.stringify(await sortedBy('level', 'desc')) === JSON.stringify([fltUr.id, fltC.id, fltSr.id]));
  check('cardOrderBy: rarity asc follows the ladder (c < sr < ur)', JSON.stringify(await sortedBy('rarity', 'asc')) === JSON.stringify([fltC.id, fltSr.id, fltUr.id]));
  check('cardOrderBy: name asc (Akira < Mio < Zumi)', JSON.stringify(await sortedBy('name', 'asc')) === JSON.stringify([fltUr.id, fltSr.id, fltC.id]));

  // DyeFilter: round-trip + where/orderBy
  const dfFull = { patterns: ['gradient', 'mystic'], mystic: true, sort: 'name' as const, dir: 'asc' as const };
  const dfRt = decodeDyeFilter(encodeDyeFilter(dfFull));
  check(
    'DyeFilter encode/decode round-trips every field',
    JSON.stringify(dfRt.patterns) === JSON.stringify(['gradient', 'mystic']) && dfRt.mystic === true && dfRt.sort === 'name' && dfRt.dir === 'asc',
  );
  check(
    'DyeFilter: default → "" and garbage decodes to default',
    encodeDyeFilter(DEFAULT_DYE_FILTER) === '' && JSON.stringify(decodeDyeFilter('!!nope')) === JSON.stringify(DEFAULT_DYE_FILTER),
  );
  const dyeOwner = await ensureUser('400000000000000002');
  await prisma.dye.createMany({
    data: [
      { ownerId: dyeOwner.id, color: '#101010', pattern: 'gradient', mystic: false, name: 'Alpha Drift' },
      { ownerId: dyeOwner.id, color: '#202020', pattern: 'mystic', mystic: true, name: 'Zeta Nova' },
      { ownerId: dyeOwner.id, color: '#303030', pattern: 'solid', mystic: false, name: 'Mid Ember' },
    ],
  });
  const patternHits = await prisma.dye.findMany({ where: dyeWhere(dyeOwner.id, { ...DEFAULT_DYE_FILTER, patterns: ['gradient'] }) });
  const mysticHits = await prisma.dye.findMany({ where: dyeWhere(dyeOwner.id, { ...DEFAULT_DYE_FILTER, mystic: true }) });
  const byName = await prisma.dye.findMany({ where: dyeWhere(dyeOwner.id, DEFAULT_DYE_FILTER), orderBy: dyeOrderBy({ ...DEFAULT_DYE_FILTER, sort: 'name', dir: 'asc' }) });
  check('dyeWhere: pattern filter', patternHits.length === 1 && patternHits[0].name === 'Alpha Drift');
  check('dyeWhere: mystic-only filter', mysticHits.length === 1 && mysticHits[0].name === 'Zeta Nova');
  check('dyeOrderBy: name asc', JSON.stringify(byName.map((d) => d.name)) === JSON.stringify(['Alpha Drift', 'Mid Ember', 'Zeta Nova']));

  console.log('— inventory & wishlist filters');
  const { DEFAULT_WISH_FILTER, decodeWishFilter, encodeWishFilter } = await import('../src/lib/wishlistView');
  const { DEFAULT_INV_FILTER, decodeInvFilter, encodeInvFilter } = await import('../src/lib/inventoryView');
  const wf = decodeWishFilter(encodeWishFilter({ rarity: ['sr', 'ur'], sort: 'rarity', dir: 'asc' }));
  check(
    'WishFilter round-trips rarity + sort',
    JSON.stringify(wf.rarity) === JSON.stringify(['sr', 'ur']) && wf.sort === 'rarity' && wf.dir === 'asc',
  );
  check(
    'WishFilter default encodes to "" and garbage decodes to default',
    encodeWishFilter(DEFAULT_WISH_FILTER) === '' && JSON.stringify(decodeWishFilter('%%%')) === JSON.stringify(DEFAULT_WISH_FILTER),
  );
  const inf = decodeInvFilter(encodeInvFilter({ status: 'applied', premium: true, sort: 'name', dir: 'desc' }));
  check(
    'InvFilter round-trips status + premium + sort',
    inf.status === 'applied' && inf.premium === true && inf.sort === 'name' && inf.dir === 'desc',
  );
  check(
    'InvFilter default encodes to "" and garbage decodes to default',
    encodeInvFilter(DEFAULT_INV_FILTER) === '' && JSON.stringify(decodeInvFilter('zz')) === JSON.stringify(DEFAULT_INV_FILTER),
  );
  check('neither filter encoding contains the customId separator', !encodeWishFilter(wf).includes(':') && !encodeInvFilter(inf).includes(':'));

  console.log('— cosmetics & clans');
  check('registries load (frames/banners)', allFrames().length >= 8 && allBanners().length >= 6);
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

  console.log('— ranked ladder math');
  const { blendThresholds, expectedScore, mmrDelta, rankForWith, recomputeRankThresholds, refreshRankThresholds, currentThresholds, SEED_THRESHOLDS, thresholdTargets } =
    await import('../src/lib/rank');
  const { bindRankedClient, computeTune, playRankedMatch, poolOverview } = await import('../src/lib/matchmaking');
  const inDiscord = { kind: 'discord', guildId: 'g1', channelId: 'ch1' } as const;
  check(
    'rank tiers at boundaries (incl. Unranked below Bronze)',
    rankForWith(500, SEED_THRESHOLDS).name === 'Unranked' &&
      rankForWith(899, SEED_THRESHOLDS).name === 'Unranked' &&
      rankForWith(900, SEED_THRESHOLDS).name === 'Bronze' &&
      rankForWith(1000, SEED_THRESHOLDS).name === 'Silver' &&
      rankForWith(1100, SEED_THRESHOLDS).name === 'Gold' &&
      rankForWith(5000, SEED_THRESHOLDS).name === 'Master',
  );
  check(
    'Elo expected score: even at equal MMR, complements sum to 1',
    Math.abs(expectedScore(1000, 1000) - 0.5) < 1e-9 &&
      Math.abs(expectedScore(1200, 1000) + expectedScore(1000, 1200) - 1) < 1e-9,
  );
  check(
    'provisional players calibrate faster (higher K)',
    mmrDelta(1000, 1000, GAME.rankedKBase, 0) === GAME.rankedKProvisional / 2 &&
      mmrDelta(1000, 1000, GAME.rankedKBase, GAME.rankedProvisionalMatches) === GAME.rankedKBase / 2,
  );
  check(
    'upset wins pay more; delta never below 1',
    mmrDelta(900, 1300, 32, 99) > mmrDelta(1300, 900, 32, 99) && mmrDelta(2400, 100, 32, 99) >= 1,
  );

  console.log('— rank tier learning (percentile cutoffs)');
  // A tidy 100-point population (1000..1990). quantile idx = floor(99*q).
  const pop = Array.from({ length: 100 }, (_, i) => 1000 + i * 10);
  const tgt = thresholdTargets(pop);
  check(
    'percentile targets land on the right quantiles',
    tgt.bronze === 1090 && tgt.silver === 1290 && tgt.gold === 1490 && tgt.platinum === 1790 && tgt.diamond === 1890 && tgt.master === 1980,
  );
  const blended = blendThresholds(SEED_THRESHOLDS, tgt, 0.5);
  check(
    'blend moves cutoffs toward targets and stays monotonic',
    blended.bronze > SEED_THRESHOLDS.bronze &&
      blended.master < tgt.master &&
      blended.bronze <= blended.silver &&
      blended.silver <= blended.gold &&
      blended.gold <= blended.platinum &&
      blended.platinum <= blended.diamond &&
      blended.diamond <= blended.master,
  );
  check(
    'a bunched population still yields non-decreasing cutoffs',
    (() => {
      const t = thresholdTargets([1000, 1000, 1000, 1000, 1200, 1200, 1200, 5000]);
      return t.bronze <= t.silver && t.silver <= t.gold && t.gold <= t.platinum && t.platinum <= t.diamond && t.diamond <= t.master;
    })(),
  );

  console.log('— matchmaking self-tuner');
  const mkMatch = (over: object = {}) => ({ aId: 'a', aMmr: 1000, bMmr: 1000, winnerId: 'a', marginPct: 0.2, waitSecA: 0, waitSecB: 0, ...over });
  const tuneCfg = { baseWindow: 150, kFactor: 32 };
  const stompy = computeTune(Array.from({ length: 8 }, () => mkMatch({ marginPct: 0.9 })), tuneCfg);
  check('too many stomps → search window narrows', stompy.baseWindow < 150);
  const tight = computeTune(Array.from({ length: 8 }, () => mkMatch({ marginPct: 0.1 })), tuneCfg);
  check('consistently tight matches → window widens', tight.baseWindow > 150);
  const upsets = computeTune(Array.from({ length: 8 }, () => mkMatch({ aMmr: 900, bMmr: 1300, winnerId: 'a', marginPct: 0.3 })), tuneCfg);
  check('favorites keep losing → K rises (adapt faster)', upsets.kFactor > 32);
  const calibrated = computeTune(Array.from({ length: 8 }, () => mkMatch({ aMmr: 1300, bMmr: 900, winnerId: 'a', marginPct: 0.3 })), tuneCfg);
  check('results match ratings → K falls (stabilize)', calibrated.kFactor < 32);
  let drift = { baseWindow: 150, kFactor: 32 };
  for (let i = 0; i < 60; i++) {
    const t = computeTune(Array.from({ length: 8 }, () => mkMatch({ marginPct: 0.9, aMmr: 900, bMmr: 1300 })), drift);
    drift = { baseWindow: t.baseWindow, kFactor: t.kFactor };
  }
  check('tuner never drifts past its hard bounds', drift.baseWindow >= 60 && drift.kFactor <= 48);

  console.log('— ranked async ghost matches');
  const rkStub = { rest: { post: async () => undefined }, users: { fetch: async () => ({ send: async () => undefined }) } } as never;
  bindRankedClient(rkStub);
  const { openNextRankedSeason: openRk, currentRankedSeason: currentRk } = await import('../src/lib/rankedSeason');
  await openRk();
  const rkSeason = await currentRk();
  check('a ranked season is open for the pool', rkSeason !== null);

  const gA = await ensureUser('410000000000000001');
  const gB = await ensureUser('410000000000000002');
  const gCardA = await prisma.$transaction((tx) => mintCard(tx, def.id, gA.id));
  const gCardB = await prisma.$transaction((tx) => mintCard(tx, def.id, gB.id));

  check("cannot rank-queue a card you don't own", !(await playRankedMatch(gA.id, gCardB.code, inDiscord)).ok);
  const injuredRk = await prisma.$transaction((tx) => mintCard(tx, def.id, gA.id));
  await prisma.card.update({ where: { id: injuredRk.id }, data: { durability: 0 } });
  check('injured cards cannot rank-queue', !(await playRankedMatch(gA.id, injuredRk.code, inDiscord)).ok);

  const first = await playRankedMatch(gA.id, gCardA.code, inDiscord);
  check(
    'first queuer of the season is enrolled but has no opponent yet',
    first.ok && first.matchId === undefined && (await prisma.rankedParticipant.count({ where: { seasonId: rkSeason!.id, userId: gA.id } })) === 1,
  );
  const gAEnrolled = await prisma.user.findUniqueOrThrow({ where: { id: gA.id } });
  check('a no-opponent queue does not count as a match', gAEnrolled.rankedMatches === 0 && gAEnrolled.mmr === 1000);

  const gBefore = await prisma.user.findUniqueOrThrow({ where: { id: gB.id } });
  const second = await playRankedMatch(gB.id, gCardB.code, inDiscord);
  check('second queuer is matched instantly and a match is logged', second.ok && typeof second.matchId === 'number');
  const gMatch = await prisma.rankedMatch.findUniqueOrThrow({ where: { id: second.matchId! } });
  check(
    'the match is the active player vs the enrolled ghost, with a recorded winner',
    gMatch.aId === gB.id && gMatch.bId === gA.id && [gA.id, gB.id].includes(gMatch.winnerId),
  );
  const gBAfter = await prisma.user.findUniqueOrThrow({ where: { id: gB.id } });
  check('only the active player counts a match and moves rating', gBAfter.rankedMatches === 1 && gBAfter.mmr !== gBefore.mmr);
  const gAGhost = await prisma.user.findUniqueOrThrow({ where: { id: gA.id } });
  check('the ghost is untouched (rating + record frozen)', gAGhost.mmr === 1000 && gAGhost.rankedMatches === 0 && gAGhost.rankedWins === 0 && gAGhost.rankedLosses === 0);
  check(
    "the active player's pool snapshot refreshes to their new rating",
    (await prisma.rankedParticipant.findUniqueOrThrow({ where: { seasonId_userId: { seasonId: rkSeason!.id, userId: gB.id } } })).mmr === gBAfter.mmr,
  );
  check('poolOverview counts this season\'s participants', (await poolOverview()).size >= 2);
  const webPlay = await playRankedMatch(gA.id, gCardA.code, { kind: 'web' });
  check('web-origin ranked match resolves (DM path, no channel)', webPlay.ok && typeof webPlay.matchId === 'number');

  console.log('— rank threshold learning (persisted, min-sample gated)');
  for (let i = 0; i < 30; i++) {
    const u = await ensureUser(`42000000000000${String(1000 + i)}`);
    await prisma.user.update({ where: { id: u.id }, data: { mmr: 800 + i * 20, rankedMatches: 1 } });
  }
  const learned = await recomputeRankThresholds();
  check(
    'learned cutoffs from a real population are monotonic',
    learned.bronze <= learned.silver && learned.silver <= learned.gold && learned.gold <= learned.platinum && learned.platinum <= learned.diamond && learned.diamond <= learned.master,
  );
  const thrRow = await prisma.rankThresholds.findUniqueOrThrow({ where: { id: 1 } });
  check('recompute persists the row with its sample size', thrRow.sampleSize >= 30 && thrRow.master === learned.master);
  await refreshRankThresholds();
  check('refresh updates the in-process cache used by rankFor', currentThresholds().master === learned.master);

  console.log('— ranked seasons (modular rewards)');
  const { finalizeRankedSeason, mergeSchedule, openNextRankedSeason, rewardForPlacement, scheduleForSeason } =
    await import('../src/lib/rankedSeason');
  const baseSched = {
    nameTemplate: 'Ranked Season {n}',
    lengthDays: 30,
    minMatches: 3,
    placementRewards: [{ upTo: 1, tickets: 50 }],
    tierRewards: { Gold: { gems: 2 } },
  };
  const mergedDefault = mergeSchedule(baseSched, undefined, 4);
  check('default schedule resolves {n} name template', mergedDefault.name === 'Ranked Season 4' && mergedDefault.lengthDays === 30);
  const mergedOverride = mergeSchedule(baseSched, { name: 'Summer Gala', lengthDays: 14 }, 5);
  check(
    'per-season override merges over defaults (unset fields fall through)',
    mergedOverride.name === 'Summer Gala' && mergedOverride.lengthDays === 14 && mergedOverride.minMatches === 3,
  );
  const liveSched = scheduleForSeason(1);
  check(
    'placement brackets: smallest matching wins, past the last → null',
    rewardForPlacement(liveSched, 1)?.tickets === 50 &&
      rewardForPlacement(liveSched, 2)?.tickets === 25 &&
      rewardForPlacement(liveSched, 11) === null,
  );

  // Full finalization: standings snapshot, stacked payouts, soft reset, queue clear
  const rsMaster = await ensureUser('300000000000000001');
  const rsPlat = await ensureUser('300000000000000002');
  const rsSilver = await ensureUser('300000000000000003');
  const rsCasual = await ensureUser('300000000000000004'); // below minMatches
  await prisma.user.update({ where: { id: rsMaster.id }, data: { mmr: 1750, rankedWins: 12, rankedLosses: 2, rankedMatches: 14 } });
  await prisma.user.update({ where: { id: rsPlat.id }, data: { mmr: 1400, rankedWins: 8, rankedLosses: 6, rankedMatches: 14 } });
  await prisma.user.update({ where: { id: rsSilver.id }, data: { mmr: 1000, rankedWins: 2, rankedLosses: 1, rankedMatches: 3 } });
  await prisma.user.update({ where: { id: rsCasual.id }, data: { mmr: 1600, rankedWins: 2, rankedLosses: 0, rankedMatches: 2 } });

  const season = await openNextRankedSeason();
  check('season opens with the schedule snapshotted onto the row', season !== null && JSON.parse(season.rewardsJson).minMatches === 3);
  await finalizeRankedSeason(season!);

  const seasonResults = await prisma.rankedSeasonResult.findMany({ where: { seasonId: season!.id }, orderBy: { rank: 'asc' } });
  check(
    'standings snapshot: MMR-ordered, tiers recorded, sub-minMatches excluded',
    seasonResults.length === 3 &&
      seasonResults[0].userId === rsMaster.id &&
      seasonResults[0].tier === 'Master' &&
      seasonResults[2].userId === rsSilver.id &&
      !seasonResults.some((r) => r.userId === rsCasual.id),
  );
  const masterAfter = await prisma.user.findUniqueOrThrow({ where: { id: rsMaster.id } });
  const silverAfter = await prisma.user.findUniqueOrThrow({ where: { id: rsSilver.id } });
  const casualAfter = await prisma.user.findUniqueOrThrow({ where: { id: rsCasual.id } });
  check(
    '#1 payout stacks tier + placement (Master 12/600/10 + top-1 50/3000/40)',
    masterAfter.tickets === rsMaster.tickets + 62 && masterAfter.balance === rsMaster.balance + 3600 && masterAfter.gems === rsMaster.gems + 50,
  );
  check(
    '#3 payout stacks tier + placement (Silver 2/100/1 + top-3 25/1500/20)',
    silverAfter.tickets === rsSilver.tickets + 27 && silverAfter.balance === rsSilver.balance + 1600 && silverAfter.gems === rsSilver.gems + 21,
  );
  check('below minMatches: no rewards, but still soft reset', casualAfter.tickets === rsCasual.tickets && casualAfter.mmr === 1300 && casualAfter.rankedMatches === 0);
  check(
    'soft reset squashes MMR toward 1000 and zeroes the seasonal record',
    masterAfter.mmr === 1375 && silverAfter.mmr === 1000 && masterAfter.rankedWins === 0 && masterAfter.rankedLosses === 0,
  );

  console.log('— admin audit log');
  const { logAdminAction } = await import('../src/lib/adminAudit');
  await logAdminAction('900000000000000001', 'ban', 'reason: test', bob.id);
  await logAdminAction('900000000000000001', 'currency.give', '500 balance', alice.id);
  const auditRows = await prisma.adminAuditLog.findMany({ orderBy: { createdAt: 'asc' } });
  check(
    'admin actions are recorded with actor, action, target, and detail',
    auditRows.length === 2 &&
      auditRows[0].actorId === '900000000000000001' &&
      auditRows[0].action === 'ban' &&
      auditRows[0].targetId === bob.id &&
      auditRows[0].detail === 'reason: test',
  );
  const { isSuperAdmin } = await import('../src/config');
  check('with SUPER_ADMINS/BOT_ADMINS both unset, nobody is a super admin', !isSuperAdmin('900000000000000001'));

  console.log('— marketplace');
  const { buyListing, cancelListing, createListing, isCardListed } = await import('../src/lib/market');
  // Fund both sides to known balances
  await prisma.user.update({ where: { id: alice.id }, data: { tickets: 1000 } });
  await prisma.user.update({ where: { id: bob.id }, data: { tickets: 1000 } });
  const sellCard = await prisma.$transaction((tx) => mintCard(tx, def.id, alice.id));

  const listReply = await createListing(alice.id, sellCard.code, 200, 'tickets');
  check('createListing succeeds for an owned card', listReply.ok && (await isCardListed(sellCard.id)));
  check('listing a non-owned card is rejected', !(await createListing(bob.id, sellCard.code, 50, 'tickets')).ok);
  check('cannot list the same card twice', !(await createListing(alice.id, sellCard.code, 300, 'tickets')).ok);
  const freshUnlisted = await prisma.$transaction((tx) => mintCard(tx, def.id, bob.id));
  check('isCardListed guard: true for listed, false for a fresh card', (await isCardListed(sellCard.id)) && !(await isCardListed(freshUnlisted.id)));

  const listingRow = await prisma.marketListing.findFirstOrThrow({ where: { cardId: sellCard.id } });
  check('cannot buy your own listing', !(await buyListing(alice.id, listingRow.id)).ok);

  const mktAliceBefore = await prisma.user.findUniqueOrThrow({ where: { id: alice.id } });
  const mktBobBefore = await prisma.user.findUniqueOrThrow({ where: { id: bob.id } });
  const buyReply = await buyListing(bob.id, listingRow.id);
  const mktAliceAfter = await prisma.user.findUniqueOrThrow({ where: { id: alice.id } });
  const mktBobAfter = await prisma.user.findUniqueOrThrow({ where: { id: bob.id } });
  const boughtCard = await prisma.card.findUniqueOrThrow({ where: { id: sellCard.id } });
  check('buy transfers card ownership to buyer', buyReply.ok && boughtCard.ownerId === bob.id);
  check('buyer pays full price', mktBobAfter.tickets === mktBobBefore.tickets - 200);
  check('seller receives price minus 5% fee (sink)', mktAliceAfter.tickets === mktAliceBefore.tickets + 200 - Math.floor(200 * GAME.marketFeePct));
  check('listing is deleted after sale', (await prisma.marketListing.findUnique({ where: { id: listingRow.id } })) === null);
  const saleEvent = await prisma.cardEvent.findFirst({ where: { cardId: sellCard.id, reason: 'market' } });
  check('sale is logged as a market CardEvent (seller → buyer)', saleEvent?.fromUserId === alice.id && saleEvent?.toUserId === bob.id);

  // Insufficient funds path
  await prisma.user.update({ where: { id: alice.id }, data: { tickets: 5 } });
  const pricey = await prisma.$transaction((tx) => mintCard(tx, def.id, bob.id));
  const pricyListing = await createListing(bob.id, pricey.code, 999, 'tickets');
  const pricyId = (await prisma.marketListing.findFirstOrThrow({ where: { cardId: pricey.id } })).id;
  check('buy rejected when buyer cannot afford it (no card moved, no listing removed)',
    pricyListing.ok &&
      !(await buyListing(alice.id, pricyId)).ok &&
      (await prisma.card.findUniqueOrThrow({ where: { id: pricey.id } })).ownerId === bob.id &&
      (await prisma.marketListing.findUnique({ where: { id: pricyId } })) !== null);
  check('seller can cancel a listing', (await cancelListing(bob.id, pricyId)).ok && !(await isCardListed(pricey.id)));

  // Frame detaches to seller, dye follows the card to buyer, on sale
  await prisma.user.update({ where: { id: alice.id }, data: { tickets: 1000 } });
  const fancyCard = await prisma.$transaction((tx) => mintCard(tx, def.id, alice.id));
  const fancyFrame = await prisma.userFrame.create({ data: { userId: alice.id, frameSlug: 'royal-gilded', cardId: fancyCard.id } });
  const fancyDye = await prisma.dye.create({ data: { ownerId: alice.id, color: '#3ecf6e', pattern: 'glow', mystic: false, name: 'Test', cardId: fancyCard.id } });
  await createListing(alice.id, fancyCard.code, 10, 'tickets');
  const fancyId = (await prisma.marketListing.findFirstOrThrow({ where: { cardId: fancyCard.id } })).id;
  await buyListing(bob.id, fancyId);
  const frameAfter = await prisma.userFrame.findUniqueOrThrow({ where: { id: fancyFrame.id } });
  const dyeAfter = await prisma.dye.findUniqueOrThrow({ where: { id: fancyDye.id } });
  check('on sale: applied frame detaches back to seller', frameAfter.cardId === null && frameAfter.userId === alice.id);
  check('on sale: applied dye follows the card to the buyer', dyeAfter.ownerId === bob.id && dyeAfter.cardId === fancyCard.id);

  console.log('— shared action libs (bot + web parity)');
  const wu1 = await ensureUser('100000000000000009');

  // daily
  const { claimDaily } = await import('../src/lib/daily');
  const dailyBefore = await prisma.user.findUniqueOrThrow({ where: { id: wu1.id } });
  const d1 = await claimDaily(wu1.id);
  const dailyAfter = await prisma.user.findUniqueOrThrow({ where: { id: wu1.id } });
  check(
    'claimDaily credits tickets + dust + gems',
    d1.ok &&
      dailyAfter.tickets === dailyBefore.tickets + GAME.dailyTickets &&
      dailyAfter.balance === dailyBefore.balance + GAME.dailyDust &&
      dailyAfter.gems === dailyBefore.gems + GAME.dailyGems,
  );
  check('claimDaily blocks a second claim the same day', !(await claimDaily(wu1.id)).ok);

  // repair
  const { repairCard } = await import('../src/lib/repair');
  await prisma.user.update({ where: { id: wu1.id }, data: { balance: 100_000 } });
  const wornCard = await prisma.$transaction((tx) => mintCard(tx, def.id, wu1.id));
  await prisma.card.update({ where: { id: wornCard.id }, data: { durability: 50 } });
  const balBeforeRepair = (await prisma.user.findUniqueOrThrow({ where: { id: wu1.id } })).balance;
  const rep = await repairCard(wu1.id, wornCard.code);
  const repairedCard = await prisma.card.findUniqueOrThrow({ where: { id: wornCard.id } });
  const balAfterRepair = (await prisma.user.findUniqueOrThrow({ where: { id: wu1.id } })).balance;
  check('repairCard restores durability and charges dust', rep.ok && repairedCard.durability === 100 && balAfterRepair === balBeforeRepair - 50 * GAME.repairCostPerPoint);
  check('repairCard on a non-owned card is rejected', !(await repairCard(bob.id, wornCard.code)).ok);

  // burn
  const { burnCard } = await import('../src/lib/burn');
  const burnMe = await prisma.$transaction((tx) => mintCard(tx, def.id, wu1.id));
  const balBeforeBurn = (await prisma.user.findUniqueOrThrow({ where: { id: wu1.id } })).balance;
  const expectedDust = burnValue(def.rarity, burnMe.condition, burnMe.morph);
  const burnedBefore = (await prisma.cardDefinition.findUniqueOrThrow({ where: { id: def.id } })).burnedCount;
  const brn = await burnCard(wu1.id, burnMe.code);
  check(
    'burnCard destroys the card and credits dust',
    brn.ok &&
      (await prisma.card.findUnique({ where: { id: burnMe.id } })) === null &&
      (await prisma.user.findUniqueOrThrow({ where: { id: wu1.id } })).balance === balBeforeBurn + expectedDust,
  );
  check('burnCard increments the definition burnedCount', (await prisma.cardDefinition.findUniqueOrThrow({ where: { id: def.id } })).burnedCount === burnedBefore + 1);
  const listedForBurn = await prisma.$transaction((tx) => mintCard(tx, def.id, wu1.id));
  await createListing(wu1.id, listedForBurn.code, 50, 'tickets');
  check('burnCard blocks a market-listed card', !(await burnCard(wu1.id, listedForBurn.code)).ok);
  await cancelListing(wu1.id, (await prisma.marketListing.findFirstOrThrow({ where: { cardId: listedForBurn.id } })).id);

  // upgrade (condition tier)
  const { upgradeCard } = await import('../src/lib/upgrade');
  await prisma.user.update({ where: { id: wu1.id }, data: { balance: 100_000 } });
  const upCard = await prisma.$transaction((tx) => mintCard(tx, def.id, wu1.id));
  await prisma.card.update({ where: { id: upCard.id }, data: { condition: 'good' } });
  const upRes = await upgradeCard(wu1.id, upCard.code);
  check('upgradeCard raises condition one tier', upRes.ok && (await prisma.card.findUniqueOrThrow({ where: { id: upCard.id } })).condition === 'excellent');
  await prisma.card.update({ where: { id: upCard.id }, data: { condition: 'mint' } });
  check('upgradeCard on a Mint card is rejected', !(await upgradeCard(wu1.id, upCard.code)).ok);

  // cosmetics: frames / banners / dyes
  const { applyDye, applyFrame, buyBanner, buyDyeWeb, buyFrame, equipBanner, removeDye, removeFrame, unequipBanner } = await import('../src/lib/cosmeticsActions');
  await prisma.user.update({ where: { id: wu1.id }, data: { gems: 100_000 } });
  const frameSlug = allFrames()[0].slug;
  const bf = await buyFrame(wu1.id, frameSlug);
  check('buyFrame grants an unapplied frame', bf.ok && (await prisma.userFrame.findFirst({ where: { userId: wu1.id, frameSlug, cardId: null } })) !== null);
  const frameTarget = await prisma.$transaction((tx) => mintCard(tx, def.id, wu1.id));
  const af = await applyFrame(wu1.id, frameSlug, frameTarget.code);
  check('applyFrame attaches to the card', af.ok && (await prisma.userFrame.findFirstOrThrow({ where: { userId: wu1.id, frameSlug } })).cardId === frameTarget.id);
  check('applyFrame on an already-framed card is rejected', !(await applyFrame(wu1.id, frameSlug, frameTarget.code)).ok);
  const rf = await removeFrame(wu1.id, frameTarget.code);
  check('removeFrame detaches the frame', rf.ok && (await prisma.userFrame.findFirstOrThrow({ where: { userId: wu1.id, frameSlug } })).cardId === null);

  const bannerSlug = allBanners()[0].slug;
  const bb = await buyBanner(wu1.id, bannerSlug);
  check(
    'buyBanner grants and auto-equips',
    bb.ok &&
      (await prisma.user.findUniqueOrThrow({ where: { id: wu1.id } })).bannerSlug === bannerSlug &&
      (await prisma.userBanner.findUnique({ where: { userId_bannerSlug: { userId: wu1.id, bannerSlug } } })) !== null,
  );
  check('buyBanner twice is rejected', !(await buyBanner(wu1.id, bannerSlug)).ok);
  check('unequipBanner clears the equipped banner', (await unequipBanner(wu1.id)).ok && (await prisma.user.findUniqueOrThrow({ where: { id: wu1.id } })).bannerSlug === null);
  check('equipBanner re-equips an owned banner', (await equipBanner(wu1.id, bannerSlug)).ok && (await prisma.user.findUniqueOrThrow({ where: { id: wu1.id } })).bannerSlug === bannerSlug);

  const dyeBuy = await buyDyeWeb(wu1.id);
  const rolledDye = await prisma.dye.findFirstOrThrow({ where: { ownerId: wu1.id, cardId: null }, orderBy: { createdAt: 'desc' } });
  check('buyDyeWeb rolls a dye into inventory', dyeBuy.ok);
  const dyeTarget = await prisma.$transaction((tx) => mintCard(tx, def.id, wu1.id));
  const ad = await applyDye(wu1.id, rolledDye.id, dyeTarget.code);
  check('applyDye paints the card', ad.ok && (await prisma.dye.findUniqueOrThrow({ where: { id: rolledDye.id } })).cardId === dyeTarget.id);
  check('removeDye washes it off', (await removeDye(wu1.id, dyeTarget.code)).ok && (await prisma.dye.findUniqueOrThrow({ where: { id: rolledDye.id } })).cardId === null);

  // clans
  const { createClan, joinClan, leaveClan } = await import('../src/lib/clanActions');
  await prisma.user.update({ where: { id: wu1.id }, data: { tickets: 100_000 } });
  const cc = await createClan(wu1.id, 'E2E Clan');
  check('createClan founds a clan and enrolls the leader', cc.ok && (await prisma.clanMember.findUnique({ where: { userId: wu1.id } })) !== null);
  check('createClan with a duplicate name is rejected', !(await createClan(bob.id, 'E2E Clan')).ok);
  const wu2 = await ensureUser('100000000000000010');
  check('joinClan adds a member', (await joinClan(wu2.id, 'E2E Clan')).ok && (await prisma.clanMember.findUnique({ where: { userId: wu2.id } })) !== null);
  const lc = await leaveClan(wu1.id);
  check('leaveClan by the leader passes leadership to the next member', lc.ok && (await prisma.clan.findFirstOrThrow({ where: { name: 'E2E Clan' } })).leaderId === wu2.id);
  check('leaveClan by the last member dissolves the clan', (await leaveClan(wu2.id)).ok && (await prisma.clan.findFirst({ where: { name: 'E2E Clan' } })) === null);

  // web trade (same DB session + atomic swap as Discord, driven by the web API)
  const { createWebTradeSession, webTradeAction } = await import('../src/lib/tradeSession');
  const wu3 = await ensureUser('100000000000000011');
  const wu4 = await ensureUser('100000000000000012');
  await prisma.user.update({ where: { id: wu4.id }, data: { balance: 500 } });
  const wu3Card = await prisma.$transaction((tx) => mintCard(tx, def.id, wu3.id));
  check('createWebTradeSession rejects a self-trade', !(await createWebTradeSession(wu3.id, wu3.id)).ok);
  const wt = await createWebTradeSession(wu3.id, wu4.id);
  const sid = wt.sessionId ?? '';
  check('createWebTradeSession opens a session', wt.ok && sid !== '');
  const addCard = await webTradeAction(sid, wu3.id, 'addcard', { code: wu3Card.code });
  const addCur = await webTradeAction(sid, wu4.id, 'currency', { tickets: '', balance: '100', gems: '' });
  check('webTradeAction adds a card and currency to each side', addCard.ok && addCur.ok);
  check('webTradeAction rejects a non-participant', !(await webTradeAction(sid, bob.id, 'lock', {})).ok);
  check('web trade: approve before both lock is rejected', !(await webTradeAction(sid, wu3.id, 'approve', {})).ok);
  const lock1 = await webTradeAction(sid, wu3.id, 'lock', {});
  const lock2 = await webTradeAction(sid, wu4.id, 'lock', {});
  check('web trade: editing a locked side is rejected', !(await webTradeAction(sid, wu3.id, 'addcard', { code: wu3Card.code })).ok);
  await webTradeAction(sid, wu3.id, 'approve', {});
  const app2 = await webTradeAction(sid, wu4.id, 'approve', {});
  const sessDone = await prisma.tradeSession.findUniqueOrThrow({ where: { id: sid } });
  check(
    'web trade executes atomically (card + currency swap, status completed)',
    lock1.ok &&
      lock2.ok &&
      app2.ok &&
      sessDone.status === 'completed' &&
      (await prisma.card.findUniqueOrThrow({ where: { id: wu3Card.id } })).ownerId === wu4.id &&
      (await prisma.user.findUniqueOrThrow({ where: { id: wu3.id } })).balance === 100 &&
      (await prisma.user.findUniqueOrThrow({ where: { id: wu4.id } })).balance === 400,
  );

  console.log('— async battle challenges (web)');
  const { createChallenge, cancelChallenge, declineChallenge, acceptChallenge, listMyChallenges } = await import('../src/lib/battleChallenge');
  const wu5 = await ensureUser('100000000000000013');
  const wu6 = await ensureUser('100000000000000014');
  const wu5Card = await prisma.$transaction((tx) => mintCard(tx, def.id, wu5.id));
  await prisma.card.update({ where: { id: wu5Card.id }, data: { durability: 100 } });
  const wu6Card = await prisma.$transaction((tx) => mintCard(tx, def.id, wu6.id));
  await prisma.card.update({ where: { id: wu6Card.id }, data: { durability: 100 } });
  await prisma.user.update({ where: { id: wu5.id }, data: { lastBattle: null } });
  await prisma.user.update({ where: { id: wu6.id }, data: { lastBattle: null } });

  check('createChallenge rejects a self-challenge', !(await createChallenge(wu5.id, wu5.id, wu5Card.code)).ok);
  check('createChallenge rejects a non-owned card', !(await createChallenge(wu5.id, wu6.id, wu6Card.code)).ok);
  const injuredCard = await prisma.$transaction((tx) => mintCard(tx, def.id, wu5.id));
  await prisma.card.update({ where: { id: injuredCard.id }, data: { durability: 0 } });
  check('createChallenge rejects an injured card', !(await createChallenge(wu5.id, wu6.id, injuredCard.code)).ok);

  const chal = await createChallenge(wu5.id, wu6.id, wu5Card.code);
  check('createChallenge succeeds for a valid card', chal.ok && Boolean(chal.challengeId));
  check('createChallenge rejects a duplicate pending challenge', !(await createChallenge(wu5.id, wu6.id, wu5Card.code)).ok);
  const chalId = chal.challengeId!;

  check('cancelChallenge rejects a non-challenger', !(await cancelChallenge(wu6.id, chalId)).ok);
  check('declineChallenge rejects a non-opponent', !(await declineChallenge(wu5.id, chalId)).ok);
  check('acceptChallenge rejects a non-opponent', !(await acceptChallenge(wu5.id, chalId, wu5Card.code)).ok);
  check('acceptChallenge rejects a card the accepter does not own', !(await acceptChallenge(wu6.id, chalId, wu5Card.code)).ok);

  const wu5BalBefore = await prisma.user.findUniqueOrThrow({ where: { id: wu5.id } });
  const wu6BalBefore = await prisma.user.findUniqueOrThrow({ where: { id: wu6.id } });
  const accepted = await acceptChallenge(wu6.id, chalId, wu6Card.code);
  const resolvedRow = await prisma.battleChallenge.findUniqueOrThrow({ where: { id: chalId } });
  check(
    'acceptChallenge resolves the fight, updates status + winner + resultJson',
    accepted.ok &&
      resolvedRow.status === 'resolved' &&
      resolvedRow.winnerId !== null &&
      resolvedRow.resultJson !== null &&
      JSON.parse(resolvedRow.resultJson!).log.length > 0,
  );
  const wu5After = await prisma.user.findUniqueOrThrow({ where: { id: wu5.id } });
  const wu6After = await prisma.user.findUniqueOrThrow({ where: { id: wu6.id } });
  const winnerBefore = resolvedRow.winnerId === wu5.id ? wu5BalBefore : wu6BalBefore;
  const winnerAfter = resolvedRow.winnerId === wu5.id ? wu5After : wu6After;
  const loserBefore = resolvedRow.winnerId === wu5.id ? wu6BalBefore : wu5BalBefore;
  const loserAfter = resolvedRow.winnerId === wu5.id ? wu6After : wu5After;
  check(
    'acceptChallenge pays the winner tickets+dust and the loser dust only',
    winnerAfter.tickets === winnerBefore.tickets + GAME.battleRewardWinTickets &&
      winnerAfter.balance === winnerBefore.balance + GAME.battleRewardWinDust &&
      loserAfter.tickets === loserBefore.tickets &&
      loserAfter.balance === loserBefore.balance + GAME.battleRewardLossDust,
  );
  check('acceptChallenge on an already-resolved challenge is rejected', !(await acceptChallenge(wu6.id, chalId, wu6Card.code)).ok);

  // Fighting sets lastBattle for both sides (real cooldown) — clear it so the
  // decline/cancel/expiry tests below aren't blocked by that cooldown.
  await prisma.user.update({ where: { id: wu5.id }, data: { lastBattle: null } });
  await prisma.user.update({ where: { id: wu6.id }, data: { lastBattle: null } });

  const chal2 = await createChallenge(wu5.id, wu6.id, wu5Card.code);
  check('declineChallenge closes a pending challenge', chal2.ok && (await declineChallenge(wu6.id, chal2.challengeId!)).ok);
  check('declined challenge no longer appears as pending', (await prisma.battleChallenge.findUniqueOrThrow({ where: { id: chal2.challengeId! } })).status === 'declined');

  const chal3 = await createChallenge(wu5.id, wu6.id, wu5Card.code);
  check('cancelChallenge closes a pending challenge', chal3.ok && (await cancelChallenge(wu5.id, chal3.challengeId!)).ok);

  // Expiry: backdate expiresAt directly, then accept must fail and flip status
  const chal4 = await createChallenge(wu5.id, wu6.id, wu5Card.code);
  await prisma.battleChallenge.update({ where: { id: chal4.challengeId! }, data: { expiresAt: new Date(Date.now() - 1000) } });
  const expiredAccept = await acceptChallenge(wu6.id, chal4.challengeId!, wu6Card.code);
  check(
    'acceptChallenge on an expired challenge is rejected and flips status',
    !expiredAccept.ok && (await prisma.battleChallenge.findUniqueOrThrow({ where: { id: chal4.challengeId! } })).status === 'expired',
  );

  const listing = await listMyChallenges(wu6.id);
  check('listMyChallenges returns resolved history for both participants', listing.recent.some((c) => c.id === chalId));

  console.log('— character grouping & /lookup');
  const { registerCharacterInDb } = await import('../src/lib/characterRegistry');
  const { buildLookup, resolveCharacter } = await import('../src/lib/lookupView');
  const { variantSlug } = await import('../src/lib/characterImport');
  // One character, two rarity variants sharing a Character grouping row.
  const reg = await registerCharacterInDb({
    slug: 'e2e-hero',
    name: 'E2E Hero',
    series: 'E2E Saga',
    sourceUrl: 'https://myanimelist.net/character/1',
    seriesUrl: 'https://myanimelist.net/anime/1',
    rarities: ['ur', 'sr'],
    imageUrl: '',
  });
  const heroChar = await prisma.character.findUniqueOrThrow({ where: { slug: 'e2e-hero' }, include: { definitions: true } });
  check('multi-rarity import creates one Character with N variant definitions', heroChar.definitions.length === 2 && heroChar.definitions.every((d) => d.characterId === heroChar.id));
  check('primary variant keeps bare slug, extra rarity gets a -suffix', reg.variants[0].slug === 'e2e-hero' && reg.variants.some((v) => v.slug === variantSlug('e2e-hero', 'sr', false)));
  const urDef = await prisma.cardDefinition.findUniqueOrThrow({ where: { slug: 'e2e-hero' } });
  const srDef = await prisma.cardDefinition.findUniqueOrThrow({ where: { slug: variantSlug('e2e-hero', 'sr', false) } });
  const lu1 = await prisma.$transaction((tx) => mintCard(tx, urDef.id, alice.id));
  await prisma.$transaction((tx) => mintCard(tx, urDef.id, bob.id));
  await prisma.$transaction((tx) => mintCard(tx, srDef.id, alice.id));
  await prisma.wishlist.create({ data: { userId: bob.id, definitionId: urDef.id } });
  const { burnCard: burnCard2 } = await import('../src/lib/burn');
  await burnCard2(alice.id, lu1.code); // burn one UR copy
  const urAfter = await prisma.cardDefinition.findUniqueOrThrow({ where: { id: urDef.id } });
  const urLive = await prisma.card.count({ where: { definitionId: urDef.id, sandboxed: false } });
  check('lookup stats: UR minted=2, burnt=1, live=1', urAfter.totalPrints === 2 && urAfter.burnedCount === 1 && urLive === 1);
  const resolved = await resolveCharacter('E2E Hero');
  check('resolveCharacter finds the character by name', resolved?.id === heroChar.id);
  const luMsg = await buildLookup(heroChar.id, 'all', 0);
  check('buildLookup renders an embed + card image for a character', !!luMsg && luMsg.embeds.length === 1 && luMsg.files.length === 1);
  const luSr = await buildLookup(heroChar.id, 'sr', 0);
  check('buildLookup rarity filter narrows the owners view', !!luSr && luSr.embeds.length === 1);

  console.log('— backups (snapshot / restore / SigV4)');
  const { createBackupBuffer, dumpDatabase, restoreFromBuffer } = await import('../src/lib/backup');
  const { signV4Canonical, sign } = await import('../src/lib/s3');
  const beforeDump = await dumpDatabase();
  check('backup dump covers all tables incl. new Character/CardEvent', beforeDump.meta.models.length >= 25 && Array.isArray(beforeDump.tables.Character) && Array.isArray(beforeDump.tables.CardEvent));
  const usersBefore = (beforeDump.tables.User as unknown[]).length;
  const cardsBefore = (beforeDump.tables.Card as unknown[]).length;
  const buf = await createBackupBuffer();
  check('backup buffer is gzipped and non-trivial', buf[0] === 0x1f && buf[1] === 0x8b && buf.length > 500);
  const restored = await restoreFromBuffer(buf);
  const afterDump = await dumpDatabase();
  check(
    'restore round-trips row counts exactly (wipe + reinsert)',
    restored.rows > 0 && (afterDump.tables.User as unknown[]).length === usersBefore && (afterDump.tables.Card as unknown[]).length === cardsBefore,
  );
  // AWS S3 SigV4 reference vector (docs "GET Object", examplebucket/test.txt).
  const refDate = '20130524T000000Z';
  const emptyHash = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
  const refHeaders = { host: 'examplebucket.s3.amazonaws.com', range: 'bytes=0-9', 'x-amz-content-sha256': emptyHash, 'x-amz-date': refDate };
  const { stringToSign, signedHeaders } = signV4Canonical({
    method: 'GET', host: 'examplebucket.s3.amazonaws.com', canonicalUri: '/test.txt', query: {}, headers: refHeaders,
    payloadHash: emptyHash, region: 'us-east-1', accessKey: 'AKIAIOSFODNN7EXAMPLE', secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', amzDate: refDate,
  });
  const refSig = sign('wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', '20130524', 'us-east-1', stringToSign);
  check(
    'S3 SigV4 signing matches AWS reference vector',
    signedHeaders === 'host;range;x-amz-content-sha256;x-amz-date' && refSig === 'f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
  );

  console.log('— gacha wish (pick 1 of 3)');
  const { startWish, pickWishCard } = await import('../src/lib/gacha');
  const { swiftnessGrade } = await import('../src/lib/stats');
  check(
    'swiftness curve: <0.5s S · <2s A · <5s B · <15s C · else F',
    swiftnessGrade(400) === 'S' && swiftnessGrade(1500) === 'A' && swiftnessGrade(3000) === 'B' && swiftnessGrade(10_000) === 'C' && swiftnessGrade(20_000) === 'F' && swiftnessGrade(null) === 'B',
  );
  const wisher = await ensureUser('100000000000000009');
  await prisma.user.update({ where: { id: wisher.id }, data: { tickets: 5 } });
  const ws = await startWish(wisher.id);
  check(
    'startWish charges one ticket and rolls wishChoices candidates',
    ws.ok && ws.defs.length === GAME.wishChoices && (await prisma.user.findUniqueOrThrow({ where: { id: wisher.id } })).tickets === 4,
  );
  if (ws.ok) {
    const session = await prisma.wishSession.findUniqueOrThrow({ where: { id: ws.sessionId } });
    const shown = session.shownAt.getTime();
    const pick = await pickWishCard(session, 1, shown + 400); // picked 400ms after shown → Swiftness S
    check(
      'pickWishCard mints the CHOSEN candidate with timed claimMs',
      pick.ok && pick.card.claimMs === 400 && pick.card.definitionId === (JSON.parse(session.defIds) as number[])[1],
    );
    const again = await pickWishCard(session, 0, shown + 500);
    check('a paid wish can only ever mint one card (double-pick blocked)', !again.ok);
  }
  const brokeWisher = await ensureUser('100000000000000010');
  check('startWish with no tickets is rejected', !(await startWish(brokeWisher.id)).ok);

  console.log('— release queue');
  const rq = await import('../src/lib/releaseQueue');
  // Release writes into the REAL data/characters.json + assets/cards — snapshot
  // and restore so the battery leaves no trace (unlike everything above, which
  // only touches the isolated test DB and render-test/).
  const charactersPath = path.join(process.cwd(), 'data', 'characters.json');
  const charactersSnapshot = fs.readFileSync(charactersPath, 'utf-8');
  const artDir = path.join(process.cwd(), 'assets', 'cards');
  const PIXEL =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  try {
    const admin = '100000000000000042';
    const created = await rq.createBatch(admin, 'E2E Batch');
    check('createBatch returns a batch id', created.ok && Boolean(created.batchId));
    const batchId = created.batchId!;

    const defCountBefore = await prisma.cardDefinition.count();
    const q1 = await rq.queueCardToBatch(admin, batchId, { slug: 'e2e-release-a', name: 'E2E Release A', series: 'E2E Series', rarities: ['sr', 'ur'], imageUrl: PIXEL });
    const q2 = await rq.queueCardToBatch(admin, batchId, { slug: 'e2e-release-b', name: 'E2E Release B', series: 'E2E Series', rarities: ['r'], imageUrl: PIXEL });
    check('queueCardToBatch stages cards with downloaded bytes', q1.ok && q2.ok);
    const requeue = await rq.queueCardToBatch(admin, batchId, { slug: 'e2e-release-a', name: 'E2E Release A', series: 'E2E Series', rarities: ['sr', 'ur'], imageUrl: PIXEL });
    check('re-queuing the same slug upserts, no duplicate', requeue.ok && (await prisma.releaseBatchCard.count({ where: { batchId } })) === 2);
    check(
      'SPOILER GUARD: queued cards have NO CardDefinition rows',
      (await prisma.cardDefinition.count()) === defCountBefore && (await prisma.cardDefinition.findUnique({ where: { slug: 'e2e-release-a' } })) === null,
    );

    // Staged art rides the backup system as base64 TEXT — verify it survives
    // the JSON dump path intact (the reason imageB64 is String, not Bytes).
    const stagedDump = (await dumpDatabase()).tables.ReleaseBatchCard as { imageB64: string }[];
    const reparsed = JSON.parse(JSON.stringify(stagedDump)) as { imageB64: string }[];
    check(
      'staged base64 payload survives the backup JSON dump round-trip',
      stagedDump.length === 2 && stagedDump.every((c, i) => typeof c.imageB64 === 'string' && c.imageB64.length > 50 && reparsed[i].imageB64 === c.imageB64),
    );

    const rel = await rq.releaseBatchNow(admin, batchId);
    const [defA, defAUr, defB] = await Promise.all([
      prisma.cardDefinition.findUnique({ where: { slug: 'e2e-release-a' } }),
      prisma.cardDefinition.findUnique({ where: { slug: 'e2e-release-a-ur' } }),
      prisma.cardDefinition.findUnique({ where: { slug: 'e2e-release-b' } }),
    ]);
    check('release mints Character + variant CardDefinitions', rel.ok && rel.summary?.released.length === 2 && Boolean(defA && defAUr && defB));
    const charsAfter = JSON.parse(fs.readFileSync(charactersPath, 'utf-8')) as { slug: string }[];
    check(
      'release writes characters.json entry + art file',
      charsAfter.some((c) => c.slug === 'e2e-release-a') && fs.existsSync(path.join(artDir, 'e2e-release-a.png')),
    );
    const batchAfter = await rq.getBatch(batchId);
    check(
      'batch marked released, staged bytes purged',
      batchAfter?.status === 'released' && batchAfter.cards.every((c) => c.releasedAt !== null && c.imageB64 === ''),
    );
    const again = await rq.releaseBatchNow(admin, batchId);
    check('double release refused, definition count stable (idempotent)', !again.ok && (await prisma.cardDefinition.count()) === defCountBefore + 3);

    const b2 = await rq.createBatch(admin, 'E2E Sched');
    await rq.queueCardToBatch(admin, b2.batchId!, { slug: 'e2e-release-b', name: 'E2E Release B', series: 'E2E Series', rarities: ['r'], imageUrl: PIXEL });
    const sched = await rq.scheduleBatch(admin, b2.batchId!, new Date(Date.now() - 1000));
    const ticked = await rq.releaseTick();
    check(
      'scheduled batch fires through releaseTick',
      sched.ok && ticked.includes(b2.batchId!) && (await rq.getBatch(b2.batchId!))?.status === 'released',
    );

    const b3 = await rq.createBatch(admin, 'E2E Cancel');
    await rq.queueCardToBatch(admin, b3.batchId!, { slug: 'e2e-release-a', name: 'E2E Release A', series: 'E2E Series', rarities: ['sr'], imageUrl: PIXEL });
    const cancelled = await rq.cancelBatch(admin, b3.batchId!);
    check('cancelled batch refuses release', cancelled.ok && !(await rq.releaseBatchNow(admin, b3.batchId!)).ok);

    const pPt = rq.parseScheduleInput('2026-01-15 10:00', 'pt');
    const pUtc = rq.parseScheduleInput('2026-01-15 10:00', 'utc');
    check(
      'parseScheduleInput: PT is UTC-8 in January, garbage rejected',
      pPt.ok && pUtc.ok && pPt.date.getTime() - pUtc.date.getTime() === 8 * 3600 * 1000 && !rq.parseScheduleInput('tomorrow', 'pt').ok,
    );
  } finally {
    fs.writeFileSync(charactersPath, charactersSnapshot);
    for (const slug of ['e2e-release-a', 'e2e-release-a-ur', 'e2e-release-b']) {
      for (const ext of ['.png', '.jpg', '.jpeg', '.webp']) {
        const p = path.join(artDir, slug + ext);
        if (fs.existsSync(p)) fs.unlinkSync(p);
      }
    }
  }

  console.log('— renderers');
  const base = { slug: def.slug, name: def.name, series: def.series, rarity: def.rarity, printNumber: 1, condition: 'mint' };
  const outDir = path.join(process.cwd(), 'render-test');
  fs.mkdirSync(outDir, { recursive: true });
  const renders: [string, Buffer][] = [
    ['e2e-normal.png', await renderCard(base)],
    ['e2e-morph.png', await renderCard({ ...base, morph: '137:invert' })],
    ['e2e-cosmetics.png', await renderCard({ ...base, frameSlug: 'royal-gilded', dye: { color: '#e8425a', pattern: 'speckle', mystic: false }, level: 5 })],
    ['e2e-dye-mystic.png', await renderCard({ ...base, dye: { color: '#a55ce8', pattern: 'mystic', mystic: true } })],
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
