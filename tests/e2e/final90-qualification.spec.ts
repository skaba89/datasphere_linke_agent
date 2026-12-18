import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { generate } from 'otplib'

// Keep the generated enrollment secret and challenge out of failure artifacts.
test.use({ trace: 'off', video: 'off', screenshot: 'off' })

test.describe('Isolated MFA', () => {
  test('TOTP login withholds the session until verification and rejects challenge reuse', async ({ request, baseURL }) => {
    expect(baseURL).toBe('http://localhost:10000')
    expect(process.env.TEST_DATABASE_URL).toMatch(/^postgresql:\/\/[^/]+@localhost:5432\/datasphere_test\?schema=public$/)
    const data = { email: randomUUID() + '@example.test', password: 'Mfa!' + randomUUID() }
    expect((await request.post('/api/auth/register', { data })).status()).toBe(201)
    const setup = await request.post('/api/2fa/setup', { data: {} })
    expect(setup.status()).toBe(200)
    const { secret } = (await setup.json()).data
    const code = async () => {
      const remaining = 30_000 - (Date.now() % 30_000)
      if (remaining < 5000) await new Promise(resolve => setTimeout(resolve, remaining + 100))
      return generate({ secret, digits: 6, period: 30, algorithm: 'sha1' })
    }
    const activation = await request.post('/api/2fa/setup', { data: { secret, token: await code() } })
    expect(activation.status()).toBe(201)
    expect((await request.post('/api/auth/logout')).status()).toBe(200)
    // Dedicated documentation-range IP for this isolated fixture; the shared
    // CI IP is intentionally exhausted by the separate rate-limit test.
    const login = await request.post('/api/auth/login', { data, headers: { 'x-forwarded-for': '192.0.2.50' } })
    expect(login.status()).toBe(200)
    const challenge = await login.json()
    expect(challenge.requiresTwoFactor).toBe(true)
    expect((await (await request.get('/api/auth/me')).json()).data).toBeNull()
    const verify = async () => request.post('/api/2fa/verify', {
      data: { token: await code(), twoFactorToken: challenge.twoFactorToken },
    })
    expect((await verify()).status()).toBe(200)
    expect((await (await request.get('/api/auth/me')).json()).data.email).toBe(data.email)
    expect((await verify()).status()).toBe(401)
  })
})

for (const width of [390, 768, 1440]) {
  test('public pages fit viewport ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    for (const path of ['/', '/login', '/register']) {
      const expectedPath = path === '/' ? '/login' : path
      const response = await page.goto(path)
      expect(response?.status()).toBe(200)
      await page.waitForURL(url => url.pathname === expectedPath, { timeout: 10_000 })
      await expect(page.locator('body')).toBeVisible()
      await expect.poll(async () => {
        try {
          return await page.evaluate(({ expectedPath, width }) => ({
            ready: location.pathname === expectedPath && document.readyState === 'complete' && document.fonts.status === 'loaded',
            overflow: document.documentElement.scrollWidth > width,
          }), { expectedPath, width })
        } catch (error) {
          if (/Execution context was destroyed|Cannot find context|navigation/i.test(String(error))) {
            return { ready: false, overflow: true }
          }
          throw error
        }
      }, { timeout: 10_000, message: `${path} at ${width}px` }).toEqual({ ready: true, overflow: false })
    }
  })
}
