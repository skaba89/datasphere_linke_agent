#!/bin/sh
set -eu
export HOSTNAME=0.0.0.0 PORT="${PORT:-10000}"
secret="${JWT_SECRET:-${DATASPHERE_AUTH_SECRET:-}}"
if [ -z "${DATABASE_URL:-}" ] || [ "${#secret}" -lt 32 ]; then
  echo 'Missing DATABASE_URL or invalid session configuration' >&2
  exit 1
fi
# Free web services have no pre-deploy step. Never serve a partial schema.
if ! node node_modules/prisma/build/index.js migrate deploy >/dev/null 2>&1; then
  echo 'Migration failed. Check prisma migrate status on the target database.' >&2
  exit 1
fi
exec node server.js
