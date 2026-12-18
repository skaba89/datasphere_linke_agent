'use strict'
// Input is non-sensitive metadata extracted from a disposable restored archive.
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { inspectHistory, missingSchema, checkChecksums } = require('./database-gate.cjs')

function assess({ tables, columns, history, counts, models, files, digest }) {
  let historyStatus
  try {
    const decision = inspectHistory(tables, history, files.map(file => file.name), { migrate: true })
    checkChecksums(history, files)
    historyStatus = decision.migrate ? 'PENDING_MIGRATIONS' : 'CURRENT'
  } catch (error) {
    historyStatus = error.code || 'INVALID_HISTORY'
  }
  const missing = missingSchema(models, columns)
  return {
    archiveSha256: digest,
    restoredInIsolatedContainer: true,
    expectedModels: models.length,
    missing: missing,
    aggregateCounts: counts,
    historyStatus,
    metadataMatch: historyStatus === 'CURRENT' && missing.length === 0,
    productionReady: false,
  }
}

function migrationFiles(root) {
  const dir = path.join(root, 'prisma', 'migrations')
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isDirectory()).map(entry => entry.name).sort()
    .map(name => {
      const sql = fs.readFileSync(path.join(dir, name, 'migration.sql'), 'utf8')
      const normalized = sql.replace(/\r\n/g, '\n')
      const sha = value => crypto.createHash('sha256').update(value).digest('hex')
      return { name, hashes: new Set([sha(sql), sha(normalized), sha(normalized.replace(/\n/g, '\r\n'))]) }
    })
}

if (require.main === module) {
  try {
    const [dir, digest] = process.argv.slice(2)
    if (!dir || !/^[0-9a-f]{64}$/.test(digest || '')) throw new Error('input')
    const { Prisma } = require('@prisma/client')
    const json = name => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))
    const counts = fs.readFileSync(path.join(dir, 'counts.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    const result = assess({
      tables: json('tables.json'), columns: json('columns.json'), history: json('ledger.json'), counts,
      models: Prisma.dmmf.datamodel.models, files: migrationFiles(process.cwd()), digest,
    })
    console.log(JSON.stringify(result, null, 2))
    if (!result.metadataMatch) process.exitCode = 3
  } catch {
    console.error('RESTORE_PROBE_REPORT_FAILED')
    process.exitCode = 3
  }
}
module.exports = { assess }
