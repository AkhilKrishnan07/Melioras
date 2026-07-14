#!/bin/sh
# Runs on every container start: syncs the schema to whatever DATABASE_URL
# points at, upserts the character roster (idempotent — safe to repeat), then
# hands off to the sharded bot process as PID 1 so signals propagate cleanly.
set -e

echo "[entrypoint] Syncing database schema..."
npx prisma db push --skip-generate --accept-data-loss

echo "[entrypoint] Seeding character roster..."
npx tsx prisma/seed.ts

echo "[entrypoint] Starting bot..."
exec node dist/index.js
