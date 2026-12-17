#!/bin/sh
# Production must never report ready while the database is incompatible.
set -eu

echo "[DataSphere] Starting production database checks"
if [ -z "${DATABASE_URL:-}" ]; then
  echo "[DataSphere] FATAL: DATABASE_URL not set"
  exit 1
fi
if [ -z "${JWT_SECRET:-}" ] && [ -z "${DATASPHERE_AUTH_SECRET:-}" ]; then
  echo "[DataSphere] WARNING: authentication secret not set"
fi

# Fail closed on missing/foreign migration history, unapproved pending migrations,
# or missing application schema. Do not retry destructive operations in background.
node ./database-gate.cjs
echo "[DataSphere] Starting Next.js on port ${PORT:-10000}"
exec node server.js
