import { z } from 'zod'
import { createDsigChat } from '@/lib/dsig-gateway'

const account = z.object({
  userId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  organizationId: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_.-]+$/),
  key: z.string().min(1).max(512).regex(/^[!-~]+$/),
}).strict()
const accounts = z.array(account).min(1).max(100)
type Chat = ReturnType<typeof createDsigChat>
type BoundChat = (prompt: string, maxTokens?: number) => ReturnType<Chat>

export type DsigAccountAccess =
  | { status: 'disabled' | 'unassigned' | 'misconfigured' }
  | { status: 'ready'; chat: BoundChat }

type Settings = Partial<Pick<NodeJS.ProcessEnv,
  'DSIG_GATEWAY_ENABLED' | 'DSIG_GATEWAY_ORIGIN' | 'DSIG_GATEWAY_ACCOUNTS_JSON' |
  'DSIG_GATEWAY_MODEL' | 'DSIG_GATEWAY_FALLBACK_MODEL'>>

export function buildDsigAccountAccess(env: Settings): (userId: string) => DsigAccountAccess {
  if (env.DSIG_GATEWAY_ENABLED !== 'true') return () => ({ status: 'disabled' })
  try {
    const raw = env.DSIG_GATEWAY_ACCOUNTS_JSON
    const origin = env.DSIG_GATEWAY_ORIGIN
    if (!raw || raw.length > 96_000 || !origin) throw new Error('DSIG configuration')
    const records = accounts.parse(JSON.parse(raw))
    const byUser = new Map<string, BoundChat>()
    const byOrg = new Map<string, { key: string; chat: Chat }>()
    const byKey = new Map<string, string>()
    for (const record of records) {
      if (byUser.has(record.userId)) throw new Error('Duplicate DSIG account')
      const previousOrg = byKey.get(record.key)
      const previous = byOrg.get(record.organizationId)
      // A server-side key may be shared only by explicitly mapped users in
      // the same organization. Never accept ambiguous tenant assignments.
      if ((previousOrg !== undefined && previousOrg !== record.organizationId)
        || (previous !== undefined && previous.key !== record.key)) throw new Error('Ambiguous DSIG account')
      const chat = previous?.chat ?? createDsigChat({
        origin,
        key: record.key,
        organizationId: record.organizationId,
        model: env.DSIG_GATEWAY_MODEL,
        fallbackModel: env.DSIG_GATEWAY_FALLBACK_MODEL,
      })
      byOrg.set(record.organizationId, { key: record.key, chat })
      byKey.set(record.key, record.organizationId)
      byUser.set(record.userId, (prompt, maxTokens) => chat(record.organizationId, prompt, maxTokens))
    }
    return userId => {
      const chat = byUser.get(userId)
      return chat ? { status: 'ready', chat } : { status: 'unassigned' }
    }
  } catch {
    // No raw JSON, secret, URL or parse exception is logged/returned.
    return () => ({ status: 'misconfigured' })
  }
}

// A long-lived registry preserves quota cooldown and circuit state per key.
// Environment rotation replaces the registry atomically, not per request.
let cached: { settings: string; lookup: ReturnType<typeof buildDsigAccountAccess> } | undefined
export function getDsigAccountAccess(userId: string): DsigAccountAccess {
  const settings = {
    DSIG_GATEWAY_ENABLED: process.env.DSIG_GATEWAY_ENABLED,
    DSIG_GATEWAY_ORIGIN: process.env.DSIG_GATEWAY_ORIGIN,
    DSIG_GATEWAY_ACCOUNTS_JSON: process.env.DSIG_GATEWAY_ACCOUNTS_JSON,
    DSIG_GATEWAY_MODEL: process.env.DSIG_GATEWAY_MODEL,
    DSIG_GATEWAY_FALLBACK_MODEL: process.env.DSIG_GATEWAY_FALLBACK_MODEL,
  }
  const signature = JSON.stringify(settings)
  if (cached?.settings !== signature) cached = { settings: signature, lookup: buildDsigAccountAccess(settings) }
  return cached.lookup(userId)
}
