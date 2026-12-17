import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'

const counter = z.number().int().nonnegative().nullish()
const response = z.object({
  model: z.string().min(1),
  text: z.string().refine(value => value.trim().length > 0),
  request_id: z.string().nullish(),
  usage: z.object({ prompt_tokens: counter, completion_tokens: counter, duration_ms: counter }),
})
const rejection = z.object({ error: z.object({ code: z.string() }) })
type Reason = 'input' | 'tenant' | 'circuit' | 'timeout' | 'transport' | 'protocol'
  | 'quota' | 'rate_limit' | 'unavailable' | 'denied' | 'http'

export class DsigError extends Error {
  constructor(readonly reason: Reason, readonly requestId: string, readonly retryAfterMs?: number) {
    super('DSIG ' + reason)
  }
}

type Options = {
  origin: string
  key: string
  organizationId: string
  model?: string
  fallbackModel?: string
  timeoutMs?: number
  observe?: (event: {
    requestId: string
    elapsedMs: number
    attempts: number
    outcome: Reason | 'ok'
  }) => void
}

function retryDelay(value: string | null) {
  if (!value) return 300
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now()
  return Number.isFinite(ms) ? Math.max(ms, 0) : Infinity
}

// One long-lived instance per server-managed organisation credential. Never
// accept the origin, credential or allowed model overrides from a request.
export function createDsigChat(options: Options) {
  const { origin, key, organizationId, model, fallbackModel, timeoutMs = 15_000, observe } = options
  if (!URL.canParse(origin) || new URL(origin).origin !== origin || !origin.startsWith('https://')
    || !/^[!-~]+$/.test(key) || !organizationId.trim()
    || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000
    || [model, fallbackModel].some(m => m !== undefined && (!m.trim() || m.length > 64))) {
    throw new Error('Invalid DSIG configuration')
  }
  let failures = 0
  let openUntil = 0
  let probing = false
  let quotaUntil = 0

  return async function chat(authorizedOrgId: string, prompt: string, maxTokens = 128) {
    const requestId = randomUUID()
    if (authorizedOrgId !== organizationId) throw new DsigError('tenant', requestId)
    if (!prompt.trim() || prompt.length > 12000 || Array.from(prompt).length > 6000
      || !Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > 256) {
      throw new DsigError('input', requestId)
    }
    const started = Date.now()
    if (quotaUntil > started) throw new DsigError('quota', requestId, quotaUntil - started)
    if (openUntil > started || probing) throw new DsigError('circuit', requestId)
    const probe = openUntil !== 0
    if (probe) probing = true
    const signal = AbortSignal.timeout(timeoutMs)
    let attempts = 0
    let outcome: Reason | 'ok' = 'ok'
    let selected = model
    try {
      for (;;) {
        attempts++
        const res = await fetch(origin + '/v1/chat', {
          method: 'POST', signal, redirect: 'error', cache: 'no-store',
          headers: {
            Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', 'X-Request-ID': requestId,
          },
          body: JSON.stringify({ prompt, max_tokens: maxTokens, model: selected }),
        })
        if (res.status === 401 || res.status === 403) {
          await res.body?.cancel().catch(() => undefined)
          throw new DsigError('denied', requestId)
        }
        const body: unknown = await res.json()
        if (res.status === 200) {
          const parsed = response.safeParse(body)
          if (!parsed.success || (selected && parsed.data.model !== selected)
            || (parsed.data.request_id != null && parsed.data.request_id !== requestId)) {
            throw new DsigError('protocol', requestId)
          }
          failures = openUntil = 0
          return { ...parsed.data, request_id: requestId }
        }
        const code = rejection.safeParse(body).data?.error.code
        const delay = retryDelay(res.headers.get('Retry-After'))
        if (res.status === 429 && code === 'quota_exceeded') {
          if (Number.isFinite(delay)) quotaUntil = Math.max(quotaUntil, Date.now() + delay)
          throw new DsigError('quota', requestId, delay)
        }
        const busy = res.status === 429 && (code === 'busy' || code === 'rate_limited')
        const unavailable = res.status === 503 && code === 'model_unavailable'
        if (!busy && !unavailable) throw new DsigError('http', requestId)
        if (attempts >= 2 || probe || delay > 2000 || Date.now() + delay >= started + timeoutMs) {
          throw new DsigError(busy ? 'rate_limit' : 'unavailable', requestId, delay)
        }
        if (unavailable && fallbackModel) selected = fallbackModel
        await sleep(delay, undefined, { signal })
      }
    } catch (error) {
      // An ambiguous POST may already be charged. Never retry transport failures.
      const failure = error instanceof DsigError ? error :
        new DsigError(signal.aborted ? 'timeout' : 'transport', requestId)
      outcome = failure.reason
      if (['timeout', 'transport', 'protocol', 'unavailable', 'http'].includes(outcome)
        && ++failures >= 3) openUntil = Date.now() + 30_000
      throw failure
    } finally {
      if (probe) probing = false
      try {
        observe?.({ requestId, elapsedMs: Date.now() - started, attempts, outcome })
      } catch { /* Telemetry must not trigger a replay. */ }
    }
  }
}
