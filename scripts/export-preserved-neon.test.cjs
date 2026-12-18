'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const path = require('node:path')
const os = require('node:os')
const script = path.join(__dirname, 'export-preserved-neon.sh')
const validHost = 'ep-example.test.neon.tech'
function check(args, expected) {
  const result = spawnSync('bash', [script, ...args], { encoding: 'utf8' })
  assert.equal(result.status, 2)
  assert.match(result.stderr, expected)
}
test('backup requires direct host and destination', () => {
  check([], /Usage:/)
  check(['ep-example-pooler.test.neon.tech', os.tmpdir()], /DIRECT_NEON_HOST_REQUIRED/)
  check(['postgresql://secret@example.com/db', os.tmpdir()], /DIRECT_NEON_HOST_REQUIRED/)
})
test('backup refuses repository storage before invoking database tools', () => {
  check([validHost, path.resolve(__dirname, '..')], /BACKUP_DIRECTORY_MUST_BE_OUTSIDE_REPOSITORY/)
})
test('backup refuses nonexistent directory before connecting', () => {
  check([validHost, path.join(os.tmpdir(), 'nonexistent-recovery-folder-' + process.pid)], /EXISTING_WRITABLE_BACKUP_DIRECTORY_REQUIRED/)
})
test('OVH wrapper parses and refuses unsafe endpoints before mounting', () => {
  const wrapper = path.join(__dirname, 'export-preserved-neon-ovh.sh')
  assert.equal(spawnSync('bash', ['-n', wrapper]).status, 0)
  const result = spawnSync('bash', [wrapper, 'ep-example-pooler.test.neon.tech', os.tmpdir()], { encoding: 'utf8' })
  assert.equal(result.status, 2)
  assert.match(result.stderr, /DIRECT_NEON_HOST_REQUIRED/)
})

test('Docker recovery helper transports the password on stdin and preserves SQL input', () => {
  const helper = path.join(__dirname, 'recovery-pg-client.sh')
  // Stub Docker locally; execute the exact shell command sent to its client.
  // This fixture uses only a synthetic credential and no database/network.
  const program = [
    'set -euo pipefail',
    'source "$1"',
    'password="fixture with spaces and \\$ signs"',
    'export PATH="$2:$PATH"',
    'docker() {',
    '  local arg',
    '  for arg in "$@"; do [[ $arg != *"fixture with spaces"* ]] || return 42; done',
    '  while [[ $1 != -c ]]; do shift; done',
    '  shift',
    '  /bin/sh -c "$1" "${@:2}"',
    '}',
    'printf "SELECT 42;\\n" | recovery_pg_client "sha256:' + 'a'.repeat(64) + '" psql',
  ].join('\n')
  const fs = require('node:fs')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recovery-helper-'))
  try {
    fs.writeFileSync(path.join(dir, 'psql'), '#!/bin/sh\n[ "$PGPASSWORD" = \'fixture with spaces and $ signs\' ] || exit 3\ncat\n', { mode: 0o700 })
    const result = spawnSync('bash', ['-c', program, 'test', helper, dir], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, 'SELECT 42;\n')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
