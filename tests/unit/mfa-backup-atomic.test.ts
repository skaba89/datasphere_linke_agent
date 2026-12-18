import { beforeEach, describe, expect, it, vi } from 'vitest'
import bcrypt from 'bcryptjs'

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  updateMany: vi.fn(),
  setSessionCookie: vi.fn(),
}))
vi.mock('@/lib/db', () => ({ db: { user: { findUnique: mocks.findUnique, updateMany: mocks.updateMany } } }))
vi.mock('@/lib/auth', () => ({ setSessionCookie: mocks.setSessionCookie, getCurrentUserId: vi.fn() }))

import { POST } from '@/app/api/2fa/verify/route'
import { generate2FAPendingToken } from '@/lib/two-factor-pending'

const userId = 'isolated-backup-test'
const code = 'BEEF-1234'
const spare = 'CAFE-5678'
const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
const request = (token = code) => new Request('http://localhost/api/2fa/verify', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ token, twoFactorToken: generate2FAPendingToken(userId) }),
})

describe('MFA recovery code atomic consumption', () => {
  let original: string
  let spareHash: string
  let stored: string
  beforeEach(async () => {
    vi.resetAllMocks()
    spareHash = await bcrypt.hash(spare, 4)
    original = JSON.stringify([await bcrypt.hash(code, 4), spareHash])
    stored = original
    // Both concurrent reads are deliberately the same pre-update snapshot.
    mocks.findUnique.mockResolvedValue({
      id: userId, email: 'isolated@example.test', name: null, plan: 'free', trialEndsAt: null,
      twoFactorEnabled: true, twoFactorSecret: secret, twoFactorBackupCodes: original,
    })
    mocks.updateMany.mockImplementation(async ({ where, data }) => {
      if (where.twoFactorBackupCodes !== stored) return { count: 0 }
      stored = data.twoFactorBackupCodes
      return { count: 1 }
    })
  })

  it('issues only one session for two concurrent uses of the same code', async () => {
    const results = await Promise.all([POST(request()), POST(request())])
    expect(results.map(r => r.status).sort()).toEqual([200, 401])
    expect(mocks.setSessionCookie).toHaveBeenCalledTimes(1)
    expect(mocks.updateMany).toHaveBeenCalledTimes(2)
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: { id: userId, twoFactorEnabled: true, twoFactorSecret: secret, twoFactorBackupCodes: original },
      data: { twoFactorBackupCodes: JSON.stringify([spareHash]) },
    })
    expect(stored).toBe(JSON.stringify([spareHash]))
  })

  it('does not issue a session if the MFA state changed', async () => {
    mocks.updateMany.mockResolvedValue({ count: 0 })
    expect((await POST(request())).status).toBe(401)
    expect(mocks.setSessionCookie).not.toHaveBeenCalled()
  })

  it('does not write or issue a session for an invalid recovery code', async () => {
    expect((await POST(request('DEAD-0000'))).status).toBe(401)
    expect(mocks.updateMany).not.toHaveBeenCalled()
    expect(mocks.setSessionCookie).not.toHaveBeenCalled()
  })
})
