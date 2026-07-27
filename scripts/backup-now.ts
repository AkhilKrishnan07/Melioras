// Force an immediate backup snapshot (into the daily tier). Handy for a manual
// off-schedule backup or to smoke-test backup config.
//
//   npm run backup:now
import { backupNow } from '../src/lib/backup';
import { prisma } from '../src/lib/db';

async function main() {
  const res = await backupNow();
  console.log(`✅ Backup written: ${res.filename} (${(res.bytes / 1024).toFixed(0)}KB)${res.s3 ? ' + mirrored to S3' : ' (volume only — no S3 configured)'}.`);
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error(`✗ Backup failed: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
});
