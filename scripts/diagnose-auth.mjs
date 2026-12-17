import { Prisma, PrismaClient } from '@prisma/client'

// No URL, database identifiers, records, hashes or raw errors in the output.
export async function inspectAuth(tx) {
  await tx.$executeRaw`SET TRANSACTION READ ONLY`
  const [tables] = await tx.$queryRaw`
    SELECT to_regclass('"User"') IS NOT NULL AS "userTable",
           to_regclass('"_prisma_migrations"') IS NOT NULL AS "ledger",
           current_schema() = 'public' AS "publicSchema"`
  const columns = await tx.$queryRaw`
    SELECT attname::text AS name, atttypid = 'text'::regtype AS "isText"
      FROM pg_catalog.pg_attribute
     WHERE attrelid = to_regclass('"User"') AND attnum > 0 AND NOT attisdropped`
  const expected = Prisma.dmmf.datamodel.models.find(m => m.name === 'User').fields
    .filter(field => field.kind === 'scalar').map(field => field.dbName || field.name)
  const missing = expected.filter(name => !columns.some(column => column.name === name))
  const hash = columns.find(c => c.name === 'passwordHash')
  const history = tables.ledger ? (await tx.$queryRaw`
    SELECT EXISTS (SELECT 1 FROM "_prisma_migrations"
                   WHERE migration_name = '20261030190000_init'
                   AND finished_at IS NOT NULL AND rolled_back_at IS NULL) AS "initialApplied",
           EXISTS (SELECT 1 FROM "_prisma_migrations"
                   WHERE finished_at IS NULL AND rolled_back_at IS NULL) AS "failedOrRunning"`)[0] : null
  return {
    ...tables, history, missing,
    passwordHash: !hash ? 'missing' : hash.isText ? 'text' : 'unexpected type',
    alternatePasswordColumn: columns.some(c => c.name !== 'passwordHash' && /pass(word|wd)|credential/i.test(c.name))
  }
}

export async function diagnose() {
  const db = new PrismaClient({ log: [] })
  try {
    const report = await db.$transaction(inspectAuth)
    console.log(JSON.stringify(report))
    return !report.missing.length && report.passwordHash === 'text' &&
      report.history?.initialApplied && !report.history.failedOrRunning ? 0 : 1
  } catch {
    console.error('Diagnostic impossible. Vérifier la connexion PostgreSQL et les droits de lecture.')
    return 2
  } finally {
    await db.$disconnect()
  }
}
