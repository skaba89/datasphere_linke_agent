#!/usr/bin/env bash
# Only the disposable PostgreSQL service created for this Actions job.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${PG_CONTAINER:-} =~ ^[0-9a-f]{12,64}$ ]] || exit 2
umask 077
dir=$(mktemp -d)
cd "$dir"
pg() { docker exec -i "$PG_CONTAINER" "$@"; }
src=datasphere_test
dst=datasphere_restore
pg pg_dump -U postgres -Fc "$src" > ci.dump
sha256sum ci.dump > ci.sha256
sha256sum --check ci.sha256
pg pg_restore --list < ci.dump > toc
grep -q '_prisma_migrations' toc
pg createdb -U postgres "$dst"
pg pg_restore --exit-on-error --single-transaction -U postgres -d "$dst" < ci.dump
for db in "$src" "$dst"; do
  # The psql restrict key changes for each dump.
  pg pg_dump -U postgres --schema-only "$db" | sed -E '/^\\(un)?restrict /d' > "$db.schema"
  pg psql -X -U postgres -d "$db" -At -v ON_ERROR_STOP=1 > "$db.counts" <<'SQL'
SELECT format('SELECT %L, count(*) FROM public.%I', tablename, tablename)
FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename
\gexec
SELECT migration_name, checksum FROM "_prisma_migrations"
WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name;
SQL
done
cmp "$src.schema" "$dst.schema"
cmp "$src.counts" "$dst.counts"
# No archive, data, or connection string leaves this ephemeral runner.
cd "$GITHUB_WORKSPACE"
DATABASE_URL='postgresql://postgres:postgres@localhost:5432/datasphere_restore?schema=public' \
  node scripts/database-gate.cjs
