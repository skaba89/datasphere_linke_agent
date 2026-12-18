import { test, expect, request as apiRequest } from '@playwright/test'
import { randomUUID } from 'node:crypto'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })

test('DSIG assistant is authenticated and fails closed before any external request when disabled', async ({ request, baseURL }) => {
  expect(baseURL).toBe('http://localhost:10000')
  expect(process.env.DSIG_GATEWAY_ENABLED !== 'true').toBe(true)
  expect((await request.post('/api/ai/dsig', { data: { prompt: 'short synthetic test' } })).status()).toBe(401)
  const client = await apiRequest.newContext({ baseURL, extraHTTPHeaders: { 'x-forwarded-for': '192.0.2.55' } })
  try {
    expect((await client.post('/api/auth/register', {
      data: { email: randomUUID() + '@example.test', password: 'Ai!' + randomUUID() },
    })).status()).toBe(201)
    const response = await client.post('/api/ai/dsig', { data: { prompt: 'short synthetic test' } })
    expect(response.status()).toBe(503)
    expect(await response.json()).toEqual({ success: false, code: 'DSIG_UNAVAILABLE' })
    expect(response.headers()['cache-control']).toContain('no-store')
  } finally { await client.dispose() }
})
