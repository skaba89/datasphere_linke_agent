import { NextResponse } from 'next/server'
import { z } from 'zod'
import { getCurrentUserId } from '@/lib/auth'
import { getDsigAccountAccess } from '@/lib/dsig-account-access'
import { DsigError } from '@/lib/dsig-gateway'
import { checkPlanFeature } from '@/lib/plans'
import { applyRateLimit, RATE_LIMITS, rateLimitHeaders } from '@/lib/rate-limit'

const input = z.object({
  prompt: z.string().min(1).max(12_000).refine(value => value.trim().length > 0 && Array.from(value).length <= 6000),
  maxTokens: z.number().int().min(1).max(256).default(128),
}).strict()
const MAX_BODY_BYTES = 48 * 1024
class BodyTooLarge extends Error {}
async function readJson(request: Request) {
  if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) throw new BodyTooLarge()
  const reader = request.body?.getReader()
  if (!reader) throw new Error('Empty request')
  let bytes = 0
  let body = ''
  const decoder = new TextDecoder('utf-8', { fatal: true })
  try {
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      bytes += part.value.byteLength
      if (bytes > MAX_BODY_BYTES) throw new BodyTooLarge()
      body += decoder.decode(part.value, { stream: true })
    }
    return JSON.parse(body + decoder.decode()) as unknown
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}
function reply(status: number, data: object, headers: Record<string, string> = {}) {
  return NextResponse.json(data, { status, headers: { 'Cache-Control': 'private, no-store', ...headers } })
}

export async function POST(request: Request) {
  try {
    const userId = await getCurrentUserId()
    if (!userId) return reply(401, { success: false, code: 'UNAUTHENTICATED' })
    const access = getDsigAccountAccess(userId)
    if (access.status === 'disabled' || access.status === 'misconfigured') {
      return reply(503, { success: false, code: 'DSIG_UNAVAILABLE' })
    }
    if (access.status !== 'ready') return reply(403, { success: false, code: 'DSIG_NOT_ASSIGNED' })
    if (!(await checkPlanFeature(userId, 'aiGeneration')).allowed) {
      return reply(402, { success: false, code: 'PLAN_REQUIRED' })
    }
    // Same per-user generation budget as the existing AI endpoint.
    const rl = applyRateLimit(request, 'ai-generate', RATE_LIMITS.aiGenerate, userId)
    if (!rl.allowed) return reply(429, { success: false, code: 'RATE_LIMITED' }, rateLimitHeaders(rl))
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return reply(415, { success: false, code: 'INVALID_CONTENT_TYPE' })
    }
    let raw: unknown
    try { raw = await readJson(request) } catch (error) {
      return reply(error instanceof BodyTooLarge ? 413 : 400, { success: false, code: 'INVALID_REQUEST_BODY' })
    }
    const parsed = input.safeParse(raw)
    if (!parsed.success) return reply(400, { success: false, code: 'INVALID_REQUEST' })
    const result = await access.chat(parsed.data.prompt, parsed.data.maxTokens)
    // Advisory output only: never publish, persist or invoke tools.
    return reply(200, {
      success: true,
      data: { text: result.text, model: result.model, usage: result.usage, requestId: result.request_id, untrusted: true },
    })
  } catch (error) {
    if (error instanceof DsigError) {
      if (error.reason === 'quota' || error.reason === 'rate_limit') {
        const headers: Record<string, string> = Number.isFinite(error.retryAfterMs) && error.retryAfterMs !== undefined
          ? { 'Retry-After': String(Math.max(1, Math.ceil(error.retryAfterMs / 1000))) } : {}
        return reply(429, { success: false, code: 'DSIG_RATE_LIMITED', requestId: error.requestId }, headers)
      }
      if (error.reason === 'timeout') return reply(504, { success: false, code: 'DSIG_TIMEOUT', requestId: error.requestId })
      if (error.reason === 'input') return reply(400, { success: false, code: 'INVALID_REQUEST' })
      return reply(503, { success: false, code: 'DSIG_UNAVAILABLE', requestId: error.requestId })
    }
    // No fallback to a different vendor or echo of provider errors/prompts.
    return reply(503, { success: false, code: 'DSIG_UNAVAILABLE' })
  }
}
