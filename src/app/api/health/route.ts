import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getAvailableProviders } from '@/lib/ai-providers'

// ============================================================
// GET /api/health
// Health check Render + diagnostics complets (debug sans SSH)
//
// Retourne :
//   - status global (ok / degraded / error)
//   - database : OK / error + message
//   - env vars critiques : présentes / manquantes
//   - config : LinkedIn, Stripe, Resend, Sentry
//   - version + uptime
// ============================================================

export async function GET() {
  const startTime = Date.now()
  const checks: Record<string, any> = {
    status: 'ok',
    timestamp: new Date().toISOString(),
    env: process.env.NODE_ENV,
    uptime: process.uptime() ? `${Math.floor(process.uptime())}s` : 'unknown',
    version: '1.0.0',
  }

  // ─── Database ───
  try {
    await db.$queryRaw`SELECT 1 as ok`
    checks.database = {
      status: 'ok',
      message: 'PostgreSQL accessible',
    }
  } catch {
    checks.database = {
      status: 'error',
      message: 'Database connection unavailable',
    }
    checks.status = 'degraded'
  }

  // ─── AI Providers ───
  checks.ai = {
    providers: getAvailableProviders(),
    geminiKey: !!process.env.GEMINI_API_KEY,
    glmKey: !!process.env.GLM_API_KEY,
    zaiKey: !!process.env.ZAI_API_KEY,
    groqKey: !!process.env.GROQ_API_KEY,
    openrouterKey: !!process.env.OPENROUTER_API_KEY,
    glmApiUrl: process.env.GLM_API_URL || 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
    zaiApiUrl: process.env.ZAI_API_URL || 'https://api.z.ai/api/paas/v4/chat/completions',
  }

  // ─── Environment variables ───
  checks.envVars = {
    DATABASE_URL: !!process.env.DATABASE_URL,
    JWT_SECRET: !!process.env.JWT_SECRET,
    DATASPHERE_AUTH_SECRET: !!process.env.DATASPHERE_AUTH_SECRET, // legacy
    NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL || 'NOT_SET',
    RENDER_EXTERNAL_URL: process.env.RENDER_EXTERNAL_URL || 'NOT_SET',
    PORT: process.env.PORT || '10000',
    NODE_ENV: process.env.NODE_ENV || 'NOT_SET',
    RENDER_SERVICE_NAME: process.env.RENDER_SERVICE_NAME || 'NOT_SET',
  }

  // ─── Integrations ───
  checks.integrations = {
    linkedin: {
      configured: !!(process.env.LINKEDIN_CLIENT_ID && process.env.LINKEDIN_CLIENT_SECRET),
      redirectUri: process.env.LINKEDIN_REDIRECT_URI ? 'SET' : 'NOT_SET',
    },
    stripe: {
      configured: !!process.env.STRIPE_SECRET_KEY,
      webhookSecret: !!process.env.STRIPE_WEBHOOK_SECRET,
      priceProMonthly: !!process.env.STRIPE_PRICE_PRO_MONTHLY,
      priceBusinessMonthly: !!process.env.STRIPE_PRICE_BUSINESS_MONTHLY,
    },
    resend: {
      configured: !!process.env.RESEND_API_KEY,
      fromEmail: process.env.EMAIL_FROM || process.env.FROM_EMAIL || 'NOT_SET',
    },
    sentry: {
      configured: !!process.env.SENTRY_DSN,
    },
    cron: {
      secretSet: !!process.env.CRON_SECRET,
    },
  }

  // ─── Database tables count (vérifie que les migrations sont appliquées) ───
  try {
    // Check an application-specific relation and the Prisma migration ledger.
    // A foreign database may have a User table but not the DataSphere schema.
    await db.$queryRaw`SELECT id FROM "PostProposal" LIMIT 0`
    await db.$queryRaw`SELECT id FROM "LinkedInAccount" LIMIT 0`
    const [migrationLedger] = await db.$queryRaw<Array<{ exists: boolean }>>`
      SELECT to_regclass(format('%I.%I', current_schema(), '_prisma_migrations')) IS NOT NULL AS "exists"
    `
    if (!migrationLedger?.exists) throw new Error('Missing migration history')
    const userCount = await db.user.count()
    checks.database.tableCount = {
      users: userCount,
    }
    checks.database.migrations = 'OK'
  } catch {
    checks.database.migrations = 'PENDING_OR_FAILED'
    checks.database.migrationError = 'Application schema or migration history unavailable'
    checks.status = 'degraded'
  }

  // ─── Response time ───
  checks.responseTimeMs = Date.now() - startTime

  // Status code : 200 si ok, 503 si degraded
  const statusCode = checks.status === 'ok' ? 200 : 503

  return NextResponse.json(checks, { status: statusCode })
}
