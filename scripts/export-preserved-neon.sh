#!/usr/bin/env bash
# Run only on a trusted local machine with encrypted storage, the official PostgreSQL 16 image
# in local Docker (no host PostgreSQL client required). Never use Render/CI or the production DB.
set -euo pipefail
set +x
umask 077
die() { printf '%s\n' "$1" >&2; exit 2; }
[[ $# == 2 ]] || die 'Usage: bash scripts/export-preserved-neon.sh DIRECT_PRESERVATION_HOST EXISTING_ENCRYPTED_DIRECTORY'
host=$1
[[ $host =~ ^ep-[a-z0-9-]+\.[a-z0-9.-]+\.neon\.tech$ && $host != *-pooler.* ]] || die 'DIRECT_NEON_HOST_REQUIRED'
[[ -d $2 && -w $2 ]] || die 'EXISTING_WRITABLE_BACKUP_DIRECTORY_REQUIRED'
dest=$(realpath -- "$2")
root=$(cd -- "$(dirname -- "$0")/.." && pwd -P)
[[ $dest != "$root" && $dest != "$root/"* ]] || die 'BACKUP_DIRECTORY_MUST_BE_OUTSIDE_REPOSITORY'
for tool in docker sha256sum; do
  command -v "$tool" >/dev/null || die "MISSING_TOOL: $tool"
done
endpoint=${DOCKER_HOST:-$(docker context inspect "$(docker context show)" --format '{{.Endpoints.docker.Host}}')}
[[ $endpoint == unix://* || $endpoint == npipe://* ]] || die 'LOCAL_DOCKER_REQUIRED'
image=$(docker image inspect --format '{{.Id}}' postgres:16 2>/dev/null) || die 'LOCAL_POSTGRES_16_IMAGE_REQUIRED'
[[ $image =~ ^sha256:[0-9a-f]{64}$ ]] || die 'INVALID_LOCAL_IMAGE_ID'
for tool in psql pg_dump pg_restore; do
  version=$(docker run --rm --pull=never --network none --entrypoint "$tool" "$image" --version) || die "IMAGE_CLIENT_CHECK_FAILED: $tool"
  [[ $version =~ PostgreSQL\)\ 16\. ]] || die "POSTGRES_16_CLIENT_REQUIRED: $tool"
done
source "$root/scripts/recovery-pg-client.sh"
[[ -t 0 ]] || die 'INTERACTIVE_TERMINAL_REQUIRED'
printf 'Verify this is the PRESERVATION branch direct endpoint in Neon: %s\n' "$host"
read -r -p 'Type PRESERVATION to confirm (never use the production endpoint): ' ack
[[ $ack == PRESERVATION ]] || die 'PRESERVATION_CONFIRMATION_REQUIRED'
read -r -p 'Database [neondb]: ' db
read -r -p 'Neon role [neondb_owner]: ' role
[[ ${db:-neondb} =~ ^[a-zA-Z0-9_][a-zA-Z0-9_-]*$ && ${role:-neondb_owner} =~ ^[a-zA-Z0-9_][a-zA-Z0-9_-]*$ ]] || die 'INVALID_DATABASE_OR_ROLE'
# No URL, password argument or Docker environment configuration.
unset password PGPASSWORD
read -r -s -p 'Neon database password: ' password
printf '\n'
[[ -n $password ]] || die 'PASSWORD_REQUIRED'
export PGHOST="$host" PGPORT=5432 PGDATABASE="${db:-neondb}" PGUSER="${role:-neondb_owner}"
export PGSSLMODE=verify-full PGSSLROOTCERT=system PGCHANNELBINDING=require PGCONNECT_TIMEOUT=15
export PGOPTIONS='-c default_transaction_read_only=on'
unset PGSERVICE PGSERVICEFILE PGHOSTADDR PGAPPNAME PGPASSFILE PGREQUIRESSL
dir=$(mktemp -d "$dest/datasphere-preservation.XXXXXXXX")
container=''
cleanup() {
  unset password PGPASSWORD
  if [[ -n $container ]]; then docker rm -f -v "$container" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
printf 'UNVERIFIED\n' > "$dir/status"
printf 'Backup working directory (private): %s\n' "$dir"
# All user schemas, including partitions, with metadata only. Excludes system
# schemas; pg_dump itself is full-database and includes large objects.
counts() {
  cat <<'SQL'
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT format('SELECT jsonb_build_array(%L,%L,count(*)::text)::text FROM %I.%I',table_schema,table_name,table_schema,table_name)
FROM information_schema.tables
WHERE table_type='BASE TABLE' AND table_schema NOT IN ('pg_catalog','information_schema') AND table_schema NOT LIKE 'pg_%'
ORDER BY table_schema COLLATE "C",table_name COLLATE "C"
\gexec
COMMIT;
SQL
}
source_sql() { recovery_pg_client "$image" psql -X -w -qAt -v ON_ERROR_STOP=1 "$@" 2>"$dir/source-private.log"; }
source_sql -c "SELECT current_database(), current_setting('transaction_read_only')" </dev/null > "$dir/source-db.txt" || die 'SOURCE_CONNECT_FAILED'
[[ $(cat "$dir/source-db.txt") == "$PGDATABASE|on" ]] || die 'SOURCE_READ_ONLY_CHECK_FAILED'
# Abort on foreign tables: standard pg_dump does not include their remote data.
foreign_count=$(source_sql -c "SELECT count(*) FROM information_schema.tables WHERE table_type='FOREIGN'" </dev/null)
[[ $foreign_count == 0 ]] || die 'FOREIGN_TABLES_REQUIRE_SEPARATE_BACKUP'
counts | source_sql > "$dir/counts-before.jsonl" || die 'SOURCE_COUNT_FAILED'
[[ -s $dir/counts-before.jsonl ]] || die 'EMPTY_INVENTORY_REFUSED'
recovery_pg_client "$image" pg_dump -w -Fc </dev/null >"$dir/database.dump" 2>"$dir/dump-private.log" || die 'PG_DUMP_FAILED'
[[ -s $dir/database.dump ]] || die 'EMPTY_ARCHIVE'
counts | source_sql > "$dir/counts-after.jsonl" || die 'SOURCE_RECOUNT_FAILED'
unset password PGPASSWORD PGHOST PGPORT PGDATABASE PGUSER PGSSLMODE PGSSLROOTCERT PGCHANNELBINDING PGOPTIONS PGCONNECT_TIMEOUT
cmp -s "$dir/counts-before.jsonl" "$dir/counts-after.jsonl" || die 'SOURCE_COUNTS_CHANGED_DURING_BACKUP'
docker run --rm -i --pull=never --network none --entrypoint pg_restore "$image" --list < "$dir/database.dump" > "$dir/archive-toc-private.txt" 2>"$dir/restore-private.log" || die 'ARCHIVE_TOC_FAILED'
grep -Eq '^;[[:space:]]+Format: CUSTOM[[:space:]]*$' "$dir/archive-toc-private.txt" || die 'CUSTOM_FORMAT_REQUIRED'
(cd "$dir" && sha256sum database.dump > SHA256SUMS)
container=$(docker run --pull=never --detach --rm --network none --pids-limit 256 --memory 2g --cpus 2 \
  --tmpfs /var/lib/postgresql/data:rw,nosuid,nodev,size=1g -e POSTGRES_HOST_AUTH_METHOD=trust "$image")
[[ $(docker inspect -f '{{.HostConfig.NetworkMode}}' "$container") == none ]] || die 'ISOLATION_CHECK_FAILED'
[[ $(docker inspect -f '{{index .HostConfig.Tmpfs "/var/lib/postgresql/data"}}' "$container") == *size=1g* ]] || die 'RESTORE_TMPFS_REQUIRED'
ready=0
for _ in $(seq 1 60); do
  if docker exec "$container" pg_isready -h 127.0.0.1 -U postgres -d postgres >/dev/null 2>&1; then ready=1; break; fi
  sleep 1
done
[[ $ready == 1 ]] || die 'RESTORE_CONTAINER_NOT_READY'
docker exec "$container" createdb -U postgres recovery_probe >/dev/null
docker exec -i "$container" pg_restore --exit-on-error --single-transaction --no-owner --no-acl -U postgres -d recovery_probe < "$dir/database.dump" > "$dir/restore-private.log" 2>&1 || die 'RESTORE_FAILED'
counts | docker exec -i "$container" psql -X -qAt -v ON_ERROR_STOP=1 -U postgres -d recovery_probe > "$dir/counts-restored.jsonl" 2>"$dir/restored-private.log" || die 'RESTORE_COUNT_FAILED'
cmp -s "$dir/counts-before.jsonl" "$dir/counts-restored.jsonl" || die 'RESTORED_TABLE_COUNTS_MISMATCH'
(cd "$dir" && sha256sum -c SHA256SUMS >/dev/null) || die 'ARCHIVE_HASH_CHANGED'
printf 'VERIFIED_RESTORE_AND_TABLE_COUNTS\n' > "$dir/status"
# An archive is not proof of compatibility with the current Prisma schema.
printf 'BACKUP_VERIFIED\nDirectory: %s\nTables: %s\n' "$dir" "$(wc -l < "$dir/counts-restored.jsonl")"
printf 'Keep this archive encrypted and private; production deployment is NOT authorized by this result.\n'
