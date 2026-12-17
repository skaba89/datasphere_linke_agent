import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { publishPostToLinkedIn } from '@/lib/linkedin-publisher'
import { PUT } from '@/app/api/linkedin/[id]/route'

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn(),
  findUnique: vi.fn(), updateMany: vi.fn(), send: vi.fn(),
}))
vi.mock('@/lib/db', () => ({ db: {
  linkedInAccount: mocks,
  postProposal: mocks,
  notification: { create: vi.fn() },
} }))
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), info: vi.fn() } }))
vi.mock('@/lib/auth', () => ({ getCurrentUserId: () => 'owner' }))
vi.mock('@/lib/linkedin-token-crypto', () => ({ decryptLinkedInToken: () => 'test-only' }))

const account = {
  id: 'a', organizationId: 'urn:li:person:member', accessToken: 'encrypted',
  tokenExpiresAt: new Date(Date.now() + 600000), scopes: 'openid,w_member_social',
}
const request = {
  userId: 'owner', proposalId: 'p', organizationId: account.organizationId,
  encryptedAccessToken: account.accessToken, content: 'test',
}

describe('LinkedIn identity enforcement (offline adapters)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubGlobal('fetch', mocks.send)
    mocks.findMany.mockResolvedValue([account])
    mocks.findUnique.mockResolvedValue({ content: 'test', updatedAt: new Date() })
    mocks.findFirst.mockResolvedValue({ id: 'a' })
  })
  afterEach(() => { vi.unstubAllGlobals() })

  it.each(['accessToken', 'refreshToken', 'tokenExpiresAt', 'scopes', 'status', 'organizationId'])(
    'rejects browser updates to %s', async field => {
      const response = await PUT(new Request('http://localhost', {
        method: 'PUT', body: JSON.stringify({ [field]: 'x' }),
      }), { params: Promise.resolve({ id: 'a' }) })
      expect(response.status).toBe(400)
      expect(mocks.update).not.toHaveBeenCalled()
    })

  it.each([
    [account, account],
    [{ ...account, tokenExpiresAt: new Date(0) }],
    [{ ...account, scopes: 'openid' }],
    [{ ...account, accessToken: 'rotated' }],
  ])('refuses ambiguous, expired, underscoped or rotated credentials %#', async (...accounts) => {
    mocks.findMany.mockResolvedValue(accounts)
    expect(await publishPostToLinkedIn(request)).toMatchObject({ code: 'ACCOUNT_DENIED' })
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('refuses a different agency account', async () => {
    mocks.findUnique.mockResolvedValue({ clientId: 'c', client: { active: true, userId: 'owner', linkedinAccountId: 'b' } })
    expect(await publishPostToLinkedIn(request)).toMatchObject({ code: 'ACCOUNT_DENIED' })
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('stops when another worker claims the approved revision', async () => {
    mocks.updateMany.mockResolvedValue({ count: 0 })
    expect(await publishPostToLinkedIn(request)).toMatchObject({ code: 'PUBLICATION_CONFLICT' })
    expect(mocks.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'p', userId: 'owner', status: 'approved', linkedinPostId: null }),
    }))
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('never retries automatically after an uncertain network failure', async () => {
    mocks.updateMany.mockResolvedValue({ count: 1 })
    mocks.send.mockRejectedValue(new Error('offline'))
    expect(await publishPostToLinkedIn(request)).toMatchObject({ code: 'PUBLISH_UNCERTAIN' })
    expect(mocks.send).toHaveBeenCalledTimes(1)
  })
})
