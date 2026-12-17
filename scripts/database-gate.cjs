'use strict'

// Production startup gate: no implicit baseline, reset, db push or data copy.
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawnSync } = require('node:child_process')

class GateError extends Error {
  constructor(code) { super(code); this.code = code }
}
function requireGate(condition, code) {
  if (!condition) throw new GateError(code)
}

function postgresUrl(value) {
  let url
  try { url = new URL(value || '') } catch { throw new GateError('INVALID_DATABASE_URL') }
  requireGate(['postgresql:', 'postgres:'].includes(url.protocol) && url.hostname && url.pathname.length > 1, 'INVALID_DATABASE_URL')
  return url
}
function isNeonPooler(url) {
  return url.hostname.endsWith('.neon.tech') && url.hostname.split('.')[0].endsWith('-pooler')
}
function canonicalHost(url) {
  return isNeonPooler(url) ? url.hostname.replace(/-pooler\./, '.') : url.hostname
}
function target(url) {
  return [canonicalHost(url), url.port || '5432', url.pathname, url.searchParams.get('schema') || 'public'].join('|')
}
function resolveUrls(runtimeValue, directValue) {
  const runtime = postgresUrl(runtimeValue)
  const direct = directValue ? postgresUrl(directValue) : new URL(runtime.href)
  requireGate(target(runtime) === target(direct), 'DATABASE_TARGET_MISMATCH')
  if (isNeonPooler(direct)) {
    requireGate(!directValue, 'DIRECT_URL_IS_POOLED')
    direct.hostname = canonicalHost(direct)
    direct.searchParams.delete('pgbouncer')
  }
  requireGate(direct.searchParams.get('pgbouncer') !== 'true', 'DIRECT_URL_IS_POOLED')
  return { runtime: runtime.href, direct: direct.href, schema: runtime.searchParams.get('schema') || 'public' }
}

function inspectHistory(tableNames, rows, migrationNames, flags = {}) {
  const hasLedger = tableNames.includes('_prisma_migrations')
  const applicationTables = tableNames.filter(name => name !== '_prisma_migrations')
  requireGate(migrationNames.length > 0, 'NO_MIGRATIONS_IN_IMAGE')
  if (!hasLedger) {
    requireGate(applicationTables.length === 0, 'NONEMPTY_SCHEMA_WITHOUT_MIGRATION_HISTORY')
    requireGate(flags.bootstrap === true, 'EMPTY_DATABASE_BOOTSTRAP_NOT_APPROVED')
    return { migrate: true }
  }
  const active = rows.filter(row => !row.rolled_back_at)
  requireGate(active.every(row => row.finished_at), 'UNRESOLVED_FAILED_MIGRATION')
  const finished = active.map(row => row.migration_name)
  requireGate(new Set(finished).size === finished.length, 'DUPLICATE_MIGRATION_HISTORY')
  requireGate(finished.every(name => migrationNames.includes(name)), 'FOREIGN_MIGRATION_HISTORY')
  requireGate(migrationNames.slice(0, finished.length).every(name => finished.includes(name)), 'NONCONTIGUOUS_MIGRATION_HISTORY')
  if (!finished.length) {
    requireGate(applicationTables.length === 0, 'NONEMPTY_SCHEMA_WITHOUT_APPLIED_MIGRATIONS')
    requireGate(flags.bootstrap === true, 'EMPTY_DATABASE_BOOTSTRAP_NOT_APPROVED')
    return { migrate: true }
  }
  requireGate(applicationTables.length > 0, 'MIGRATION_HISTORY_WITHOUT_APPLICATION_TABLES')
  const pending = finished.length < migrationNames.length
  requireGate(!pending || flags.migrate === true, 'PENDING_MIGRATIONS_NOT_APPROVED')
  return { migrate: pending }
}
function missingSchema(models, columns) {
  const byTable = new Map()
  for (const row of columns) {
    if (!byTable.has(row.table_name)) byTable.set(row.table_name, new Set())
    byTable.get(row.table_name).add(row.column_name)
  }
  return models.flatMap(model => {
    const table = model.dbName || model.name
    if (!byTable.has(table)) return [table]
    return model.fields.filter(field => field.kind !== 'object')
      .map(field => field.dbName || field.name)
      .filter(field => !byTable.get(table).has(field))
      .map(field => table + '.' + field)
  })
}
function migrationFiles(root) {
  const dir = path.join(root, 'prisma', 'migrations')
  const result = fs.readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name).sort()
    .map(name => {
      const sql = fs.readFileSync(path.join(dir, name, 'migration.sql'), 'utf8')
      const normalized = sql.replace(/\r\n/g, '\n')
      const hash = value => crypto.createHash('sha256').update(value).digest('hex')
      return { name, hashes: new Set([hash(sql), hash(normalized), hash(normalized.replace(/\n/g, '\r\n'))]) }
    })
  requireGate(result.length > 0, 'NO_MIGRATIONS_IN_IMAGE')
  return result
}
function checkChecksums(rows, files) {
  const byName = new Map(files.map(file => [file.name, file.hashes]))
  for (const row of rows.filter(row => row.finished_at && !row.rolled_back_at)) {
    requireGate(byName.get(row.migration_name)?.has(row.checksum), 'MIGRATION_CHECKSUM_MISMATCH')
  }
}
function quotedIdentifier(name) { return '"' + name.replace(/"/g, '""') + '"' }

async function inspectDatabase(url, schema, PrismaClient, includeHistory = true) {
  const client = new PrismaClient({ datasourceUrl: url, log: [] })
  try {
    const current = await client.$queryRaw`SELECT current_database() AS database_name, current_schema() AS schema_name`
    requireGate(current[0]?.schema_name === schema, 'DATABASE_SCHEMA_NOT_VISIBLE')
    const tables = await client.$queryRaw`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = ${schema} AND table_type = 'BASE TABLE'
    `
    const tableNames = tables.map(row => row.table_name)
    const columns = await client.$queryRaw`
      SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = ${schema}
    `
    // The only dynamic identifier is quoted; no data values or credentials are logged.
    const history = includeHistory && tableNames.includes('_prisma_migrations')
      ? await client.$queryRawUnsafe(
        'SELECT migration_name, checksum, finished_at, rolled_back_at FROM ' +
        quotedIdentifier(schema) + '."_prisma_migrations"')
      : []
    return { tableNames, columns, history }
  } finally { await client.$disconnect() }
}

function safeCode(output) {
  const match = String(output || '').match(/\bP[0-9]{4}\b/)
  return match ? match[0] : 'MIGRATION_COMMAND_FAILED'
}
async function run() {
  const urls = resolveUrls(process.env.DATABASE_URL, process.env.DIRECT_URL || process.env.DATABASE_URL_UNPOOLED)
  const { PrismaClient, Prisma } = require('@prisma/client')
  const files = migrationFiles(process.cwd())
  const names = files.map(file => file.name)
  const before = await inspectDatabase(urls.direct, urls.schema, PrismaClient)
  const decision = inspectHistory(before.tableNames, before.history, names, {
    bootstrap: process.env.ALLOW_EMPTY_DATABASE_BOOTSTRAP === 'true',
    migrate: process.env.ALLOW_SCHEMA_MIGRATION === 'true',
  })
  checkChecksums(before.history, files)
  if (decision.migrate) {
    const binary = path.resolve('node_modules/prisma/build/index.js')
    requireGate(fs.existsSync(binary), 'PRISMA_CLI_NOT_IN_IMAGE')
    const result = spawnSync(process.execPath, [binary, 'migrate', 'deploy'], {
      env: { ...process.env, DATABASE_URL: urls.direct },
      encoding: 'utf8', maxBuffer: 1024 * 1024,
    })
    requireGate(result.status === 0, safeCode(result.stderr || result.stdout))
  }
  const after = await inspectDatabase(urls.direct, urls.schema, PrismaClient)
  requireGate(!inspectHistory(after.tableNames, after.history, names).migrate, 'MIGRATIONS_NOT_COMPLETE')
  checkChecksums(after.history, files)
  const app = await inspectDatabase(urls.runtime, urls.schema, PrismaClient)
  // The app role must be able to read the same history as the migration role.
  inspectHistory(app.tableNames, app.history, names)
  checkChecksums(app.history, files)
  const missing = missingSchema(Prisma.dmmf.datamodel.models, app.columns)
  requireGate(missing.length === 0, 'APPLICATION_SCHEMA_MISMATCH')
  console.log('[DataSphere] Database gate passed: migration history and application tables/columns verified')
}
if (require.main === module) {
  run().catch(error => {
    // Prisma messages may contain URL/user/provider details; emit only a stable code.
    const code = error instanceof GateError ? error.code : safeCode(error?.code || error?.message)
    console.error('[DataSphere] Database gate refused startup:', code)
    process.exitCode = 1
  })
}
module.exports = { resolveUrls, inspectHistory, missingSchema, checkChecksums }
