'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { resolveUrls, inspectHistory, missingSchema, checkChecksums } = require('./database-gate.cjs')
const migrations = ['20260101_init', '20260102_add_model']
const row = (migration_name, extra = {}) => ({ migration_name, finished_at: new Date(), rolled_back_at: null, ...extra })
const assertCode = (callback, code) => assert.throws(callback, error => error.code === code)

test('incident: refuses a populated foreign schema, even with both flags enabled', () => {
  assertCode(() => inspectHistory(['User', 'Post', 'LinkedInAccount'], [], migrations, { bootstrap: true, migrate: true }), 'NONEMPTY_SCHEMA_WITHOUT_MIGRATION_HISTORY')
})
test('empty database cannot be silently bootstrapped', () => {
  assertCode(() => inspectHistory([], [], migrations), 'EMPTY_DATABASE_BOOTSTRAP_NOT_APPROVED')
  assert.deepEqual(inspectHistory([], [], migrations, {bootstrap:true}), {migrate:true})
})
test('complete compatible history does not run migration again', () => {
  assert.deepEqual(inspectHistory(['_prisma_migrations','User'], migrations.map(name => row(name)), migrations), {migrate:false})
})
test('pending migration needs explicit approval', () => {
  const history = [row(migrations[0])]
  assertCode(() => inspectHistory(['_prisma_migrations','User'], history, migrations), 'PENDING_MIGRATIONS_NOT_APPROVED')
  assert.deepEqual(inspectHistory(['_prisma_migrations','User'], history, migrations, {migrate:true}), {migrate:true})
})
test('refuses another app history', () => {
  assertCode(() => inspectHistory(['_prisma_migrations','User'], [row('foreign_init')], migrations), 'FOREIGN_MIGRATION_HISTORY')
})
test('refuses unresolved Prisma failures', () => {
  assertCode(() => inspectHistory(['_prisma_migrations','User'], [row(migrations[0],{finished_at:null})], migrations), 'UNRESOLVED_FAILED_MIGRATION')
})
test('rejects gaps and duplicate successful history', () => {
  assertCode(() => inspectHistory(['_prisma_migrations','User'], [row(migrations[1])], migrations), 'NONCONTIGUOUS_MIGRATION_HISTORY')
  assertCode(() => inspectHistory(['_prisma_migrations','User'], [row(migrations[0]),row(migrations[0])], migrations), 'DUPLICATE_MIGRATION_HISTORY')
})
test('uses direct Neon endpoint for migration but retains pooled runtime URL and TLS parameters', () => {
  const input='postgresql://test:fake@ep-test-pooler.c-3.eu-central-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require&pgbouncer=true'
  const result=resolveUrls(input)
  assert.equal(new URL(result.runtime).hostname,'ep-test-pooler.c-3.eu-central-1.aws.neon.tech')
  assert.equal(new URL(result.direct).hostname,'ep-test.c-3.eu-central-1.aws.neon.tech')
  assert.equal(new URL(result.direct).searchParams.get('sslmode'),'require')
  assert.equal(new URL(result.direct).searchParams.get('channel_binding'),'require')
  assert.equal(new URL(result.direct).searchParams.has('pgbouncer'),false)
})
test('rejects direct URL targeting a different database, schema, endpoint or pooled URL', () => {
  const input='postgresql://test:fake@ep-test-pooler.c-3.eu-central-1.aws.neon.tech/neondb?schema=public'
  assertCode(() => resolveUrls(input,input),'DIRECT_URL_IS_POOLED')
  for (const other of [
    'postgresql://test:fake@ep-other.c-3.eu-central-1.aws.neon.tech/neondb',
    'postgresql://test:fake@ep-test.c-3.eu-central-1.aws.neon.tech/other',
    'postgresql://test:fake@ep-test.c-3.eu-central-1.aws.neon.tech/neondb?schema=other',
  ]) assertCode(() => resolveUrls(input,other),'DATABASE_TARGET_MISMATCH')
})
test('ordinary PostgreSQL stays on the same connection', () => {
  const url='postgresql://test:fake@db:5432/datasphere'
  assert.equal(resolveUrls(url).direct,url)
})
test('schema guard checks mapped table, scalar/enum column names and ignores relation objects', () => {
  const models=[{name:'User',dbName:'users',fields:[{name:'id',kind:'scalar'},{name:'email',dbName:'email_address',kind:'scalar'},{name:'posts',kind:'object'}]},{name:'PostProposal',fields:[]}]
  assert.deepEqual(missingSchema(models,[{table_name:'users',column_name:'id'}]),['users.email_address','PostProposal'])
  assert.deepEqual(missingSchema(models,[{table_name:'users',column_name:'id'},{table_name:'users',column_name:'email_address'},{table_name:'PostProposal',column_name:'id'}]),[])
})
test('checks applied SQL checksum without altering migration metadata', () => {
  const files=[{name:migrations[0],hashes:new Set(['correct'])}]
  assert.doesNotThrow(() => checkChecksums([row(migrations[0],{checksum:'correct'})],files))
  assertCode(() => checkChecksums([row(migrations[0],{checksum:'changed'})],files),'MIGRATION_CHECKSUM_MISMATCH')
})
