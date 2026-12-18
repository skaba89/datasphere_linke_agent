#!/usr/bin/env bash
# Interactive operator wrapper. Never mount or format a block device.
set -euo pipefail
set +x
umask 077
die() { printf '%s\n' "$1" >&2; exit 2; }
[[ $# == 2 ]] || die 'Usage: bash scripts/export-preserved-neon-ovh.sh DIRECT_PRESERVATION_HOST PRIVATE_CIPHER_DIRECTORY'
host=$1
[[ $host =~ ^ep-[a-z0-9-]+\.[a-z0-9.-]+\.neon\.tech$ && $host != *-pooler.* ]] || die 'DIRECT_NEON_HOST_REQUIRED'
[[ -t 0 ]] || die 'INTERACTIVE_TERMINAL_REQUIRED'
for tool in gocryptfs mountpoint realpath psql pg_dump pg_restore docker sha256sum; do
  command -v "$tool" >/dev/null || die "MISSING_TOOL: $tool"
done
[[ -c /dev/fuse && -r /dev/fuse && -w /dev/fuse ]] || die 'FUSE_NOT_AVAILABLE_USE_EXISTING_ENCRYPTED_VOLUME'
unmount=$(command -v fusermount3 || command -v fusermount) || die 'FUSE_UNMOUNT_NOT_AVAILABLE'
root=$(cd -- "$(dirname -- "$0")/.." && pwd -P)
cipher=$(realpath -m -- "$2")
[[ $cipher != "$root" && $cipher != "$root/"* && $cipher != / && $cipher != "$HOME" ]] || die 'PRIVATE_CIPHER_DIRECTORY_REQUIRED'
mkdir -p -m 700 -- "$cipher"
[[ -O $cipher && ! -L $2 ]] || die 'CIPHER_DIRECTORY_MUST_BE_OWNED_BY_OPERATOR'
[[ $(stat -c '%a' "$cipher") == 700 ]] || die 'CIPHER_DIRECTORY_PERMISSIONS_MUST_BE_700'
if [[ ! -f $cipher/gocryptfs.conf ]]; then
  [[ -z $(find "$cipher" -mindepth 1 -maxdepth 1 -print -quit) ]] || die 'REFUSE_INITIALIZING_NONEMPTY_DIRECTORY'
  printf 'Choose a strong encryption password and retain the recovery key privately.\n'
  gocryptfs -init "$cipher"
fi
plain=$(mktemp -d "${TMPDIR:-/tmp}/datasphere-plaintext-mount.XXXXXXXX")
cleanup() {
  if mountpoint -q "$plain"; then
    "$unmount" -u "$plain" || { printf 'UNMOUNT_REQUIRED: %s\n' "$plain" >&2; return 1; }
  fi
  rmdir -- "$plain" || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
gocryptfs "$cipher" "$plain"
mountpoint -q "$plain" || die 'ENCRYPTED_MOUNT_FAILED'
bash "$root/scripts/export-preserved-neon.sh" "$host" "$plain"
"$unmount" -u "$plain"
rmdir -- "$plain"
trap - EXIT
printf 'Encrypted archive directory: %s\n' "$cipher"
printf 'Mount is closed. Retain the encryption password/recovery key separately.\n'
