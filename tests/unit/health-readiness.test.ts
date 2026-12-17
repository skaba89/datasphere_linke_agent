import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from '@/app/api/health/route'
import { db } from '@/lib/db'

vi.mock('@/lib/db', () => ({ db: { $queryRaw: vi.fn() } }))

describe('public readiness contract', () => {
  const query = vi.mocked(db.$queryRaw)
  beforeEach(() => {
    query.mockReset()
    query.mockResolvedValue([])
  })

  it('only exposes availability and timing', async () => {
    query.mockResolvedValueOnce([{ valid: true }])
    const response = await GET()
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toContain('no-store')
    expect(await response.json()).toEqual({
      status: 'ok', database: { status: 'ok', migrations: 'OK' },
      responseTimeMs: expect.any(Number), uptime: expect.any(String),
    })
    expect(query).toHaveBeenCalledTimes(4)
  })

  it('rejects invalid history', async () => {
    query.mockResolvedValueOnce([{ valid: false }])
    expect((await GET()).status).toBe(503)
  })

  it('rejects a missing authentication column without leaking the diagnostic', async () => {
    query.mockResolvedValueOnce([{ valid: true }])
    query.mockRejectedValueOnce(new Error('private database details'))
    const response = await GET()
    expect(response.status).toBe(503)
    expect(await response.text()).not.toContain('private database details')
  })
})
