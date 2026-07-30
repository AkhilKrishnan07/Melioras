// One-shot pre-launch reset.
//
//   npm run reset:launch -- --yes
//
// DESTRUCTIVE — two things, one transaction:
//   1. Deletes every CardDefinition whose slug has no real art file at
//      assets/cards/<slug>.(png|jpg|jpeg|webp), plus Character rows left with
//      no variants. (Procedural-art placeholders are not launch content.)
//   2. Wipes all player state: users, cards, card history, drops, trades,
//      market listings, cosmetics inventories (frames/dyes/banners),
//      wishlists, wish sessions, battles, ranked/war standings, clans — and
//      resets totalPrints/burnedCount to 0 on the surviving definitions.
//
// KEEPS: GuildConfig, BotSetting, BannedUser, AdminAuditLog, RankThresholds,
// MatchmakingConfig, and the WarSeason/RankedSeason calendar rows.
//
// Requires --yes to actually run; without it, prints what WOULD happen.
import * as fs from 'fs';
import * as path from 'path';

const ART_EXTS = ['.png', '.jpg', '.jpeg', '.webp'];

function hasArt(slug: string): boolean {
  const dir = path.join(process.cwd(), 'assets', 'cards');
  return ART_EXTS.some((ext) => fs.existsSync(path.join(dir, slug + ext)));
}

async function main() {
  const confirmed = process.argv.includes('--yes') || process.argv.includes('-y');
  const { prisma } = await import('../src/lib/db');

  const defs = await prisma.cardDefinition.findMany({ select: { id: true, slug: true, series: true } });
  const artless = defs.filter((d) => !hasArt(d.slug));

  const counts = {
    users: await prisma.user.count(),
    cards: await prisma.card.count(),
    definitions: defs.length,
  };

  console.log(`Definitions in DB: ${counts.definitions} — ${artless.length} without art:`);
  for (const d of artless) console.log(`  - ${d.slug} (${d.series})`);
  console.log(`Users: ${counts.users}, minted cards: ${counts.cards}`);

  if (!confirmed) {
    console.log('\n⚠️  DRY RUN — pass --yes to wipe all player data and delete the definitions above.');
    await prisma.$disconnect();
    process.exit(0);
  }

  const artlessIds = artless.map((d) => d.id);
  await prisma.$transaction(async (tx) => {
    // Player state, children before parents (FK order).
    await tx.tradeItem.deleteMany();
    await tx.tradeSession.deleteMany();
    await tx.marketListing.deleteMany();
    await tx.cardEvent.deleteMany();
    await tx.dropItem.deleteMany();
    await tx.drop.deleteMany();
    await tx.dye.deleteMany();
    await tx.userFrame.deleteMany();
    await tx.userBanner.deleteMany();
    await tx.wishlist.deleteMany();
    await tx.wishSession.deleteMany();
    await tx.battleChallenge.deleteMany();
    await tx.card.deleteMany();
    await tx.rankedQueue.deleteMany();
    await tx.rankedParticipant.deleteMany();
    await tx.rankedMatch.deleteMany();
    await tx.rankedSeasonResult.deleteMany();
    await tx.clanMember.deleteMany();
    await tx.clan.deleteMany();
    await tx.warResult.deleteMany();
    await tx.importDraft.deleteMany();
    await tx.user.deleteMany();

    // Artless definitions and now-empty character groupings.
    await tx.cardDefinition.deleteMany({ where: { id: { in: artlessIds } } });
    await tx.character.deleteMany({ where: { definitions: { none: {} } } });

    // Fresh mint counters on everything that survives.
    await tx.cardDefinition.updateMany({ data: { totalPrints: 0, burnedCount: 0 } });
  });

  const left = await prisma.cardDefinition.count();
  console.log(`\n✅ Reset complete. ${artless.length} artless definitions removed, ${left} remain (all with art).`);
  console.log('All player data wiped; every definition back to 0 prints / 0 burns.');
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error(`\n✗ Reset failed: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
});
