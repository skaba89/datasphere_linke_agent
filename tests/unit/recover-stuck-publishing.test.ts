import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from '@/app/api/cron/recover-stuck-publishing/route'

const adapter = vi.hoisted(() => ({
  scan: vi.fn(),
  update: vi.fn(),
  notify: vi.fn(),
  logError: vi.fn(),
}))
vi.mock('@/lib/db', () => ({
  db: {
    postProposal: { findMany: adapter.scan },
    $transaction: async (run: (tx: unknown) => Promise<boolean>) => run({
      postProposal: { updateMany: adapter.update },
      notification: { create: adapter.notify },
    }),
  },
}))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), error: adapter.logError } }))

const now = new Date('2026-12-17T15:00:00Z')
const proposal = { id: 'p', userId: 'owner', title: 'Review', updatedAt: new Date('2026-12-17T14:44:00Z') }
function run(token = 'local-test') {
  return GET(new Request('http://localhost/api/cron/recover-stuck-publishing', {
    headers: { Authorization: 'Bearer ' + token },
  }))
}

describe('ambiguous LinkedIn deliveries (offline transaction adapter)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(now)
    vi.stubEnv('CRON_SECRET', 'local-test')
    adapter.scan.mockResolvedValue([proposal])
    adapter.update.mockResolvedValue({ count: 1 })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  it('authenticates before reading candidates', async () => {
    expect((await run('wrong')).status).toBe(401)
    expect(adapter.scan).not.toHaveBeenCalled()
  })

  it('never restores an uncertain POST to the approved queue', async () => {
    const response = await run()
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ data: { recovered: 0, failed: 1, errors: 0 } })
    expect(adapter.scan).toHaveBeenCalledWith(expect.objectContaining({
      where: { status: 'publishing', updatedAt: { lt: new Date('2026-12-17T14:45:00Z') } },
      take: 100,
    }))
    expect(adapter.update).toHaveBeenCalledTimes(1)
    expect(adapter.update).toHaveBeenCalledWith({
      where: { id: 'p', userId: 'owner', status: 'publishing', updatedAt: proposal.updatedAt },
      data: { status: 'failed', errorMessage: expect.stringContaining('incertain') },
    })
    expect(adapter.notify).toHaveBeenCalledWith({
      data: expect.objectContaining({ userId: 'owner', type: 'linkedin' }),
    })
  })

  it('does not notify twice when a competing cron sees the same candidate', async () => {
    adapter.update.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 })
    const responses = await Promise.all([run(), run()])
    const results = await Promise.all(responses.map(r => r.json()))
    expect(results.map(r => r.data.skipped).sort()).toEqual([0, 1])
    expect(adapter.notify).toHaveBeenCalledTimes(1)
  })

  it('quarantines ownerless rows without notifying anyone', async () => {
    adapter.scan.mockResolvedValue([{ ...proposal, userId: null }])
    expect(await (await run()).json()).toMatchObject({ data: { failed: 1, recovered: 0 } })
    expect(adapter.notify).not.toHaveBeenCalled()
  })

  it('reports a failed transaction without echoing database diagnostics', async () => {
    adapter.notify.mockRejectedValue(new Error('private-details'))
    const response = await run()
    expect(response.status).toBe(500)
    expect(await response.json()).toMatchObject({ success: false, data: { errors: 1, failed: 0 } })
    expect(JSON.stringify(adapter.logError.mock.calls)).not.toContain('private-details')
  })

  it('redacts scan errors in logs and in the HTTP response', async () => {
    adapter.scan.mockRejectedValue(new Error('private-details'))
    const response = await run()
    expect(response.status).toBe(500)
    expect(await response.text()).not.toContain('private-details')
    expect(JSON.stringify(adapter.logError.mock.calls)).not.toContain('private-details')
  })
})
