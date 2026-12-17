import { db } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET() {
  const headers = { 'Cache-Control': 'no-store' }
  try {
    const secret = process.env.JWT_SECRET || process.env.DATASPHERE_AUTH_SECRET
    if (!secret || secret.length < 32) throw new Error()
    const [state] = await db.$queryRaw<{ ready: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM "_prisma_migrations"
        WHERE migration_name = '20261217120000_editorial'
          AND finished_at IS NOT NULL AND rolled_back_at IS NULL
      ) AND NOT EXISTS (
        SELECT 1 FROM "_prisma_migrations"
        WHERE finished_at IS NULL AND rolled_back_at IS NULL
      ) AS ready
    `
    if (!state?.ready) throw new Error()
    // Validate the login projection even when the migration ledger looks complete.
    // LIMIT 0 resolves column references without reading any account data.
    await db.$queryRaw`SELECT u.id, u.email, u.name, u."passwordHash", u.role, u.plan,
                              u."trialEndsAt", u."twoFactorEnabled", u."twoFactorSecret",
                              u."createdAt", u."updatedAt", c."teamId", a."approvedAt", p."origin"
                       FROM "User" u, "CommentReply" c, "AgentMemory" a, "Prospect" p
                       LIMIT 0`
    return Response.json({ status: 'ok' }, { headers })
  } catch {
    return Response.json({ status: 'unavailable' }, { status: 503, headers })
  }
}
