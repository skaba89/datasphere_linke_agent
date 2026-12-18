'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { assess } = require('./historical-restore-report.cjs')

const base = {
  tables: ['User', '_prisma_migrations'],
  columns: [{ table_name: 'User', column_name: 'id' }],
  history: [{ migration_name: '001_init', checksum: 'hash', finished_at: 'today', rolled_back_at: null }],
  counts: [{ table: 'User', count: '9' }],
  models: [{ name: 'User', fields: [{ name: 'id', kind: 'scalar' }] }],
  files: [{ name: '001_init', hashes: new Set(['hash']) }],
  digest: '0'.repeat(64),
}
test('report actual matches but never claims production readiness', () => {
  const result = assess(base)
  assert.equal(result.historyStatus, 'CURRENT')
  assert.equal(result.metadataMatch, true)
  assert.equal(result.productionReady, false)
  assert.deepEqual(result.aggregateCounts, base.counts)
})
test('untracked nonempty backup must not be baselined', () => {
  const result = assess({ ...base, tables: ['User'], history: [] })
  assert.equal(result.historyStatus, 'NONEMPTY_SCHEMA_WITHOUT_MIGRATION_HISTORY')
  assert.equal(result.metadataMatch, false)
})
test('pending migration, bad checksums or missing columns never give metadata match', () => {
  assert.equal(assess({ ...base, files: [...base.files, { name: '002_next', hashes: new Set(['next']) }] }).historyStatus, 'PENDING_MIGRATIONS')
  assert.equal(assess({ ...base, history: [{ ...base.history[0], checksum: 'tampered' }] }).historyStatus, 'MIGRATION_CHECKSUM_MISMATCH')
  assert.deepEqual(assess({ ...base, columns: [] }).missing, ['User'])
  assert.equal(assess({ ...base, columns: [] }).metadataMatch, false)
})
