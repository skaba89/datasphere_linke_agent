import { NextResponse } from 'next/server'
import { db } from '@/lib/db'

export const dynamic = 'force-dynamic'

// Public Render probe. Keep environment, accounts and provider diagnostics private.
export async function GET() {
  const started = Date.now()
  let ready = false
  try {
    const [ledger] = await db.$queryRaw<Array<{ valid: boolean }>>`
      SELECT count(*) > 0
         AND count(*) = count(finished_at)
         AND count(*) = count(DISTINCT migration_name) AS valid
      FROM "_prisma_migrations"
      WHERE rolled_back_at IS NULL
    `
    // Check actual read permissions and application-specific columns without reading rows.
    await db.$queryRaw`SELECT "passwordHash" FROM "User" LIMIT 0`
    await db.$queryRaw`SELECT id FROM "PostProposal" LIMIT 0`
    await db.$queryRaw`SELECT id FROM "LinkedInAccount" LIMIT 0`
    ready = ledger?.valid === true
  } catch {
    // A missing table, unavailable database or denied grant must return 503.
  }
  return NextResponse.json({
    status: ready ? 'ok' : 'degraded',
    database: {
      status: ready ? 'ok' : 'error',
      migrations: ready ? 'OK' : 'PENDING_OR_FAILED',
    },
    responseTimeMs: Date.now() - started,
    uptime: `${Math.floor(process.uptime())}s`,
  }, { status: ready ? 200 : 503, headers: { 'Cache-Control': 'no-store' } })
}
