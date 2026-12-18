#!/usr/bin/env bash
# Real PostgreSQL fixture in CI, never connects to Neon or production.
set -euo pipefail
umask 077
root=$(cd -- "$(dirname -- "$0")/.." && pwd)
source "$root/scripts/recovery-pg-client.sh"
tmp=$(mktemp -d)
src=''
dst=''
cleanup() {
  unset password
  [[ -z $src ]] || docker rm -f -v "$src" >/dev/null 2>&1 || true
  [[ -z $dst ]] || docker rm -f -v "$dst" >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT
image=$(docker image inspect --format '{{.Id}}' postgres:16)
password='fixture only $ with spaces'
src=$(docker run --rm --detach --pull=never --network bridge \
  -e POSTGRES_PASSWORD="$password" "$image")
for i in $(seq 1 60); do
  if docker exec "$src" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; then break; fi
  sleep 1
done
docker exec "$src" psql -X -U postgres -v ON_ERROR_STOP=1 -c \
  "CREATE TABLE history_fixture(id integer PRIMARY KEY, label text); INSERT INTO history_fixture VALUES (1,'one'),(2,'two');"
export PGHOST=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$src")
export PGPORT=5432 PGUSER=postgres PGDATABASE=postgres
# Only this temporary bridge fixture has TLS disabled. The production exporter
# hard-codes verify-full/system CA and channel binding.
export PGSSLMODE=disable PGCHANNELBINDING=disable PGCONNECT_TIMEOUT=5
export PGOPTIONS='-c default_transaction_read_only=on'
unset PGSSLROOTCERT PGPASSWORD
result=$(printf "SELECT count(*), current_setting('transaction_read_only') FROM history_fixture;\n" |
  recovery_pg_client "$image" psql -X -w -qAt -v ON_ERROR_STOP=1)
[[ $result == '2|on' ]]
if recovery_pg_client "$image" psql -X -w -qAt -v ON_ERROR_STOP=1 -c 'CREATE TABLE denied(id int)' </dev/null >/dev/null 2>&1; then
  echo 'Fixture read-only guard failed' >&2
  exit 1
fi
recovery_pg_client "$image" pg_dump -w -Fc </dev/null > "$tmp/fixture.dump"
[[ -s $tmp/fixture.dump ]]
docker run --rm -i --pull=never --network none --entrypoint pg_restore "$image" --list < "$tmp/fixture.dump" > "$tmp/toc"
grep -Eq '^;[[:space:]]+Format: CUSTOM[[:space:]]*$' "$tmp/toc"
unset password PGHOST PGPORT PGUSER PGDATABASE PGSSLMODE PGCHANNELBINDING PGOPTIONS PGCONNECT_TIMEOUT
dst=$(docker run --rm --detach --pull=never --network none --tmpfs /var/lib/postgresql/data:rw,nosuid,nodev,size=1g -e POSTGRES_HOST_AUTH_METHOD=trust "$image")
[[ $(docker inspect -f '{{.HostConfig.NetworkMode}}' "$dst") == none ]]
[[ $(docker inspect -f '{{index .HostConfig.Tmpfs "/var/lib/postgresql/data"}}' "$dst") == *size=1g* ]]
for i in $(seq 1 60); do
  if docker exec "$dst" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; then break; fi
  sleep 1
done
docker exec "$dst" createdb -U postgres recovered
docker exec -i "$dst" pg_restore --exit-on-error --single-transaction --no-owner --no-acl -U postgres -d recovered < "$tmp/fixture.dump"
[[ $(docker exec "$dst" psql -X -qAt -U postgres -d recovered -c 'SELECT count(*) FROM history_fixture') == 2 ]]
echo 'RECOVERY_DOCKER_CLIENT_FIXTURE_VERIFIED'
