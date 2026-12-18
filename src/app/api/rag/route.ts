import { NextResponse } from 'next/server'
import { z } from 'zod'
import { getCurrentUserId } from '@/lib/auth'
import { applyRateLimit, rateLimitHeaders } from '@/lib/rate-limit'
import { ingestPrivateDocument, privateDocumentHistory, RagStoreError, searchPrivateCorpus } from '@/lib/rag-store'

const source = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/)
const input = z.discriminatedUnion('action', [
  z.object({ action: z.literal('ingest'), sourceId: source, text: z.string().min(1).max(256 * 1024) }).strict(),
  z.object({ action: z.literal('search'), query: z.string().min(1).max(512), limit: z.number().int().min(1).max(20).optional() }).strict(),
  z.object({ action: z.literal('history'), sourceId: source }).strict(),
])
const MAX_BODY_BYTES = 512 * 1024
const noStore = { 'Cache-Control': 'private, no-store' }
class BodyTooLarge extends Error {}

async function readJson(request: Request): Promise<unknown> {
  if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) throw new BodyTooLarge()
  const reader = request.body?.getReader()
  if (!reader) throw new Error('Empty request')
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let body = ''
  try {
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      bytes += part.value.byteLength
      if (bytes > MAX_BODY_BYTES) throw new BodyTooLarge()
      body += decoder.decode(part.value, { stream: true })
    }
    body += decoder.decode()
    return JSON.parse(body)
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

function reply(status: number, data: object, headers: Record<string, string> = {}) {
  return NextResponse.json(data, { status, headers: { ...noStore, ...headers } })
}

export async function POST(request: Request) {
  try {
    const userId = await getCurrentUserId()
    if (!userId) return reply(401, { success: false, code: 'UNAUTHENTICATED' })
    // No browser-provided scope, organization, credentials or URLs.
    const rl = applyRateLimit(request, 'private-rag', { limit: 30, windowMs: 60_000 }, userId)
    if (!rl.allowed) return reply(429, { success: false, code: 'RATE_LIMITED' }, rateLimitHeaders(rl))
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return reply(415, { success: false, code: 'INVALID_CONTENT_TYPE' })
    }
    let raw: unknown
    try {
      raw = await readJson(request)
    } catch (error) {
      return reply(error instanceof BodyTooLarge ? 413 : 400, { success: false, code: 'INVALID_REQUEST_BODY' })
    }
    const parsed = input.safeParse(raw)
    if (!parsed.success) return reply(400, { success: false, code: 'INVALID_REQUEST' })
    const value = parsed.data
    const data = value.action === 'ingest'
      ? await ingestPrivateDocument(userId, value.sourceId, value.text)
      : value.action === 'search'
        ? await searchPrivateCorpus(userId, value.query, value.limit)
        : await privateDocumentHistory(userId, value.sourceId)
    return reply(200, { success: true, data })
  } catch (error) {
    if (error instanceof RagStoreError && error.code === 'RAG_CONFLICT') {
      return reply(409, { success: false, code: error.code })
    }
    if (error instanceof Error) {
      if (error.message === 'RAG capacity') return reply(409, { success: false, code: 'RAG_CAPACITY' })
      if (error.message === 'RAG review required') return reply(422, { success: false, code: 'RAG_REVIEW_REQUIRED' })
      if (['RAG input', 'RAG source', 'RAG query'].includes(error.message)) return reply(400, { success: false, code: 'INVALID_REQUEST' })
    }
    // Never return or log Prisma messages, queries, excerpts or raw input.
    return reply(500, { success: false, code: 'RAG_UNAVAILABLE' })
  }
}
