// Restore the database from a backup snapshot produced by src/lib/backup.ts.
//
//   npm run restore:backup -- ./backups/daily/2026-07-27T00-00-00-000Z.json.gz --yes
//
// DESTRUCTIVE: wipes every table the snapshot covers, then re-inserts its rows
// (one transaction — a failure rolls back, leaving the DB untouched). Requires
// --yes to actually run; without it, prints what WOULD happen and exits.
import * as fs from 'fs';
import * as path from 'path';

async function main() {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith('--'));
  const confirmed = args.includes('--yes') || args.includes('-y');
  if (!file) {
    console.error('Usage: npm run restore:backup -- <path-to-backup.json.gz> --yes');
    process.exit(1);
  }
  const abs = path.resolve(file);
  if (!fs.existsSync(abs)) {
    console.error(`✗ File not found: ${abs}`);
    process.exit(1);
  }

  const { restoreFromBuffer, dumpDatabase } = await import('../src/lib/backup');
  const { prisma } = await import('../src/lib/db');

  const buffer = fs.readFileSync(abs);
  console.log(`Restoring from ${path.relative(process.cwd(), abs)} (${(buffer.length / 1024).toFixed(0)}KB)…`);

  if (!confirmed) {
    const before = await dumpDatabase();
    const counts = Object.entries(before.tables).map(([m, r]) => `${m}:${r.length}`);
    console.log('\n⚠️  DRY RUN — pass --yes to actually restore (this WIPES and replaces every table).');
    console.log(`Current DB row counts: ${counts.join(', ')}`);
    await prisma.$disconnect();
    process.exit(0);
  }

  const res = await restoreFromBuffer(buffer);
  console.log(`\n✅ Restored ${res.rows} rows across ${res.tables} tables.`);
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error(`\n✗ Restore failed: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
});
