#!/usr/bin/env bash
# Read a trusted PostgreSQL custom archive and restore ONLY into a new,
# network-disabled local Docker container. Never uses DATABASE_URL or Render.
set -euo pipefail
umask 077
if [[ $# != 2 || ! -f $1 || ! -r $1 || ! $2 =~ ^[0-9a-fA-F]{64}$ ]]; then
  echo 'Usage: bash scripts/historical-restore-check.sh /path/backup.dump EXPECTED_SHA256' >&2
  exit 2
fi
backup=$1
expected=$(printf '%s' "$2" | tr '[:upper:]' '[:lower:]')
actual=$(sha256sum -- "$backup" | awk '{print $1}')
if [[ $actual != "$expected" ]]; then
  echo 'RESTORE_PROBE_HASH_MISMATCH' >&2
  exit 2
fi
root=$(cd -- "$(dirname -- "$0")/.." && pwd)
image=postgres:16
endpoint=${DOCKER_HOST:-$(docker context inspect "$(docker context show)" --format '{{.Endpoints.docker.Host}}')}
[[ $endpoint == unix://* || $endpoint == npipe://* ]] || { echo 'RESTORE_PROBE_LOCAL_DOCKER_REQUIRED' >&2; exit 2; }
docker image inspect "$image" >/dev/null 2>&1 || { echo 'RESTORE_PROBE_LOCAL_IMAGE_REQUIRED' >&2; exit 2; }
tmp=$(mktemp -d)
container=''
cleanup() {
  if [[ -n $container ]]; then docker rm -f -v "$container" >/dev/null 2>&1 || true; fi
  rm -rf -- "$tmp"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
# No port, network, host bind mount, production credential or privileged mode.
# Trust auth is confined to this disposable, network-disabled instance.
container=$(docker run --pull=never --detach --rm --network none --pids-limit 256 --memory 2g \
  --cpus 2 -e POSTGRES_HOST_AUTH_METHOD=trust "$image")
[[ "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$container")" == none ]] || exit 2
pg() { docker exec -i "$container" "$@"; }
ready=0
for _ in $(seq 1 60); do
  if pg pg_isready -h 127.0.0.1 -U postgres -d postgres >/dev/null 2>&1; then ready=1; break; fi
  sleep 1
done
[[ $ready == 1 ]] || { echo 'RESTORE_PROBE_START_FAILED' >&2; exit 2; }
if ! timeout 120 docker exec -i "$container" pg_restore --list < "$backup" > "$tmp/toc" 2> "$tmp/restore.log"; then
  echo 'RESTORE_PROBE_CUSTOM_ARCHIVE_REQUIRED' >&2
  exit 2
fi
# Accept only custom archives, not executable plain SQL dumps.
grep -Eq '^;[[:space:]]+Format: CUSTOM[[:space:]]*$' "$tmp/toc" || { echo 'RESTORE_PROBE_CUSTOM_ARCHIVE_REQUIRED' >&2; exit 2; }
pg createdb -U postgres recovery_probe >/dev/null 2>&1
if ! timeout 600 docker exec -i "$container" pg_restore --exit-on-error --single-transaction --no-owner --no-acl \
  -U postgres -d recovery_probe < "$backup" > "$tmp/restore.log" 2>&1; then
  echo 'RESTORE_PROBE_RESTORE_FAILED' >&2
  exit 3
fi
# Re-hash original after restore to detect archive changes during inspection.
[[ "$(sha256sum -- "$backup" | awk '{print $1}')" == "$expected" ]] || { echo 'RESTORE_PROBE_ARCHIVE_CHANGED' >&2; exit 3; }
sql() { pg psql -X -U postgres -d recovery_probe -At -v ON_ERROR_STOP=1 "$@" 2> "$tmp/metadata.log"; }
sql -c "SELECT COALESCE(json_agg(table_name), '[]'::json) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'" > "$tmp/tables.json"
sql -c "SELECT COALESCE(json_agg(row_to_json(c)), '[]'::json) FROM (SELECT table_name,column_name FROM information_schema.columns WHERE table_schema='public') c" > "$tmp/columns.json"
if sql -c "SELECT to_regclass('public.\"_prisma_migrations\"') IS NOT NULL" | grep -qx t; then
  sql -c 'SELECT COALESCE(json_agg(row_to_json(m)), '\''[]'\''::json) FROM (SELECT migration_name,checksum,finished_at,rolled_back_at FROM public."_prisma_migrations") m' > "$tmp/ledger.json" 2> "$tmp/restore.log" || { echo 'RESTORE_PROBE_INVALID_LEDGER' >&2; exit 3; }
else
  printf '[]\n' > "$tmp/ledger.json"
fi
# Only aggregate counts of known application tables, no user rows or credentials.
sql > "$tmp/counts.jsonl" <<'SQL'
SELECT format('SELECT json_build_object(''table'', %L, ''count'', count(*)::text) FROM public.%I', tablename, tablename)
FROM pg_tables WHERE schemaname = 'public'
AND tablename IN ('User','LinkedInAccount','PostProposal','Team','Prospect','CrmSequence','CrmMessage')
ORDER BY tablename
\gexec
SQL
cd "$root"
node scripts/historical-restore-report.cjs "$tmp" "$expected"
