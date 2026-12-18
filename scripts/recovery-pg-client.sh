#!/usr/bin/env bash
# Sourced by the recovery exporter. Secret travels via stdin, not Docker
# inspectable configuration, command arguments, or a host-mounted file.
recovery_pg_client() {
  local image=$1
  shift
  case "${1:-}" in psql|pg_dump) ;; *) return 2 ;; esac
  [[ $image =~ ^sha256:[0-9a-f]{64}$ && -n ${password:-} ]] || return 2
  { printf '%s\n' "$password"; cat; } |
    docker run --rm -i --pull=never --network bridge \
      --pids-limit 128 --memory 1g --cpus 1 --cap-drop ALL \
      --security-opt no-new-privileges \
      --env PGHOST --env PGPORT --env PGDATABASE --env PGUSER \
      --env PGSSLMODE --env PGSSLROOTCERT --env PGCHANNELBINDING \
      --env PGCONNECT_TIMEOUT --env PGOPTIONS \
      --entrypoint /bin/sh "$image" -c \
      'IFS= read -r PGPASSWORD && [ -n "$PGPASSWORD" ] || exit 2
       export PGPASSWORD
       exec "$@"' pg-client "$@"
}
