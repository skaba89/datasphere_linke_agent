import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { TOTP } from 'otplib'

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
    const totp = new TOTP({ digits: 6, period: 30, algorithm: 'sha1' })
    const code = async () => {
      const remaining = 30_000 - (Date.now() % 30_000)
      if (remaining < 2000) await new Promise(resolve => setTimeout(resolve, remaining + 100))
      return totp.generate({ secret })
    }
    const activation = await request.post('/api/2fa/setup', { data: { secret, token: await code() } })
    expect(activation.status()).toBe(201)
    expect((await request.post('/api/auth/logout')).status()).toBe(200)
    const login = await request.post('/api/auth/login', { data })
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
      const response = await page.goto(path)
      expect(response?.status()).toBe(200)
      await expect(page.locator('body')).toBeVisible()
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(width)
    }
  })
}
