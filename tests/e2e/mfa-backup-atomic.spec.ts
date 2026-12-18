import { test, expect, request as apiRequest } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import bcrypt from 'bcryptjs'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })

test('a recovery code cannot create two concurrent sessions on PostgreSQL', async ({ baseURL }) => {
  // Never connect a fixture test to an external application or database.
  expect(baseURL).toBe('http://localhost:10000')
  const database = process.env.TEST_DATABASE_URL
  if (!database || !/^postgresql:\/\/[^/]+@localhost:5432\/datasphere_test\?schema=public$/.test(database)) {
    throw new Error('An isolated localhost datasphere_test database is required')
  }
  expect(process.env.DATABASE_URL === database).toBe(true)
  const prisma = new PrismaClient({ datasourceUrl: database })
  const a = await apiRequest.newContext({ baseURL })
  const b = await apiRequest.newContext({ baseURL })
  const credentials = { email: randomUUID() + '@example.test', password: 'Mfa!' + randomUUID() }
  const code = 'A1B2-C3D4'
  const otherHash = await bcrypt.hash('E5F6-7890', 10)
  const original = JSON.stringify([await bcrypt.hash(code, 10), otherHash])
  try {
    const user = await prisma.user.create({ data: {
      email: credentials.email,
      passwordHash: await bcrypt.hash(credentials.password, 10),
      twoFactorEnabled: true,
      twoFactorSecret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
      twoFactorBackupCodes: original,
    } })
    const clients = [a, b]
    const challenges = await Promise.all(clients.map(async client => {
      const login = await client.post('/api/auth/login', {
        data: credentials,
        headers: { 'x-forwarded-for': '192.0.2.52' },
      })
      expect(login.status()).toBe(200)
      const result = await login.json()
      expect(result.requiresTwoFactor).toBe(true)
      return result.twoFactorToken as string
    }))
    const results = await Promise.all(clients.map((client, i) => client.post('/api/2fa/verify', {
      data: { token: code, twoFactorToken: challenges[i] },
    })))
    expect(results.map(r => r.status()).sort()).toEqual([200, 401])
    const sessions = await Promise.all(clients.map(async client => (await (await client.get('/api/auth/me')).json()).data))
    expect(sessions.filter(s => s?.email === credentials.email)).toHaveLength(1)
    expect(sessions.filter(s => s === null)).toHaveLength(1)
    const saved = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { twoFactorBackupCodes: true } })
    expect(saved.twoFactorBackupCodes === JSON.stringify([otherHash])).toBe(true)
  } finally {
    await Promise.all([a.dispose(), b.dispose(), prisma.$disconnect()])
  }
})
