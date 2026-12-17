import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDsigChat } from '../../src/lib/dsig-gateway'

const config = { origin: 'https://test.invalid', key: 'dummy', organizationId: 'org' }
const reject = (status: number, code: string, wait = '0') =>
  Response.json({ error: { code } }, { status, headers: { 'Retry-After': wait } })

afterEach(() => { vi.unstubAllGlobals() })

describe('DSIG chat contract (isolated transport)', () => {
  it('refuses cross-tenant access, invalid configuration and oversized requests before transport', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    expect(() => createDsigChat({ ...config, origin: 'http://test.invalid' })).toThrow()
    const chat = createDsigChat(config)
    await expect(chat('other', 'text')).rejects.toMatchObject({ reason: 'tenant' })
    await expect(chat('org', 'text', 257)).rejects.toMatchObject({ reason: 'input' })
    await expect(chat('org', 'x'.repeat(6001))).rejects.toMatchObject({ reason: 'input' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('uses the server model by default, falls back on explicit unavailability and emits safe timing', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(reject(503, 'model_unavailable'))
      .mockResolvedValueOnce(Response.json({ model: 'alt', text: 'result', usage: { prompt_tokens: 4 } }))
    vi.stubGlobal('fetch', fetch)
    const observe = vi.fn()
    const chat = createDsigChat({ ...config, fallbackModel: 'alt', observe })
    const result = await chat('org', 'private')
    expect(result.usage.prompt_tokens).toBe(4)
    const [url, first] = fetch.mock.calls[0]
    expect(url).toBe(config.origin + '/v1/chat')
    expect(first.headers.Authorization).toBe('Bearer dummy')
    expect(first.headers['X-Request-ID']).toBe(result.request_id)
    expect(first.redirect).toBe('error')
    expect(JSON.parse(first.body)).toEqual({ prompt: 'private', max_tokens: 128 })
    expect(JSON.parse(fetch.mock.calls[1][1].body).model).toBe('alt')
    expect(observe).toHaveBeenCalledWith({
      requestId: result.request_id, attempts: 2, elapsedMs: expect.any(Number), outcome: 'ok',
    })
  })

  it('honours quota cooldown without substituting another model', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(reject(429, 'quota_exceeded', '60'))
    vi.stubGlobal('fetch', fetch)
    const chat = createDsigChat({ ...config, fallbackModel: 'alt' })
    for (let n = 0; n < 2; n++) await expect(chat('org', 'x')).rejects.toMatchObject({ reason: 'quota' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('bounds retries even under persistent rate limiting', async () => {
    const fetch = vi.fn(async () => reject(429, 'rate_limited'))
    vi.stubGlobal('fetch', fetch)
    await expect(createDsigChat(config)('org', 'x')).rejects.toMatchObject({ reason: 'rate_limit' })
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('does not retry a denied request, an ambiguous 503 or excessive Retry-After', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(reject(403, 'forbidden'))
      .mockResolvedValueOnce(reject(503, 'quota_unavailable'))
      .mockResolvedValueOnce(reject(429, 'busy', '60'))
    vi.stubGlobal('fetch', fetch)
    const chat = createDsigChat(config)
    for (const reason of ['denied', 'http', 'rate_limit']) {
      await expect(chat('org', 'x')).rejects.toMatchObject({ reason })
    }
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('never retries ambiguous failures or exposes provider details and opens the circuit', async () => {
    const fetch = vi.fn().mockRejectedValue(new Error('private'))
    vi.stubGlobal('fetch', fetch)
    const chat = createDsigChat(config)
    for (let n = 0; n < 3; n++) await expect(chat('org', 'x')).rejects.toThrow(/^DSIG transport$/)
    await expect(chat('org', 'x')).rejects.toMatchObject({ reason: 'circuit' })
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('aborts a slow provider exactly once', async () => {
    const fetch = vi.fn((_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason))
    }))
    vi.stubGlobal('fetch', fetch)
    await expect(createDsigChat({ ...config, timeoutMs: 20 })('org', 'x')).rejects.toMatchObject({ reason: 'timeout' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('rejects an unexpected model without another charge', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ model: 'other', text: 'ok', usage: {} }))
    vi.stubGlobal('fetch', fetch)
    const chat = createDsigChat({ ...config, model: 'selected' })
    await expect(chat('org', 'x')).rejects.toMatchObject({ reason: 'protocol' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})
