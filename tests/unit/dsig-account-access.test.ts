import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildDsigAccountAccess, getDsigAccountAccess } from '@/lib/dsig-account-access'

const entries = [
  { userId: 'alice', organizationId: 'alpha', key: 'dummy-alpha' },
  { userId: 'bob', organizationId: 'beta', key: 'dummy-beta' },
]
const settings = {
  DSIG_GATEWAY_ENABLED: 'true',
  DSIG_GATEWAY_ORIGIN: 'https://test.invalid',
  DSIG_GATEWAY_ACCOUNTS_JSON: JSON.stringify(entries),
}
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

describe('server-owned DSIG account binding', () => {
  it('fails closed for disabled, missing, malformed or ambiguous configuration', () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    expect(buildDsigAccountAccess({})('alice')).toEqual({ status: 'disabled' })
    expect(buildDsigAccountAccess({ DSIG_GATEWAY_ENABLED: 'true' })('alice')).toEqual({ status: 'misconfigured' })
    const invalid = [
      [...entries, { userId: 'mallory', organizationId: 'other', key: 'dummy-alpha' }],
      [...entries, { userId: 'alice', organizationId: 'other', key: 'unique' }],
      [...entries, { userId: 'mallory', organizationId: 'alpha', key: 'other-key' }],
    ]
    for (const candidate of invalid) {
      expect(buildDsigAccountAccess({ ...settings, DSIG_GATEWAY_ACCOUNTS_JSON: JSON.stringify(candidate) })('alice')).toEqual({ status: 'misconfigured' })
    }
    expect(buildDsigAccountAccess({ ...settings, DSIG_GATEWAY_ORIGIN: 'http://test.invalid' })('alice')).toEqual({ status: 'misconfigured' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('chooses credentials from the authenticated account and never transmits tenant overrides', async () => {
    const fetch = vi.fn(async () => Response.json({ model: 'short', text: 'result', usage: {} }))
    vi.stubGlobal('fetch', fetch)
    const lookup = buildDsigAccountAccess(settings)
    expect(lookup('mallory')).toEqual({ status: 'unassigned' })
    for (const user of ['alice', 'bob']) {
      const access = lookup(user)
      if (access.status !== 'ready') throw new Error('test configuration')
      await access.chat('test prompt', 24)
    }
    expect(fetch.mock.calls.map(call => (call as unknown as [string, RequestInit])[1].headers)).toEqual([
      expect.objectContaining({ Authorization: 'Bearer dummy-alpha' }),
      expect.objectContaining({ Authorization: 'Bearer dummy-beta' }),
    ])
    const options = (fetch.mock.calls[0] as unknown as [string, RequestInit])[1]
    expect(JSON.parse(String(options.body))).toEqual({ prompt: 'test prompt', max_tokens: 24 })
  })

  it('shares cooldown only within an explicitly shared organization', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ error: { code: 'quota_exceeded' } }, {
      status: 429, headers: { 'Retry-After': '60' },
    })).mockResolvedValueOnce(Response.json({ model: 'short', text: 'result', usage: {} }))
    vi.stubGlobal('fetch', fetch)
    const lookup = buildDsigAccountAccess({ ...settings, DSIG_GATEWAY_ACCOUNTS_JSON: JSON.stringify([
      ...entries, { userId: 'colleague', organizationId: 'alpha', key: 'dummy-alpha' },
    ]) })
    const a = lookup('alice'), c = lookup('colleague'), b = lookup('bob')
    if (a.status !== 'ready' || b.status !== 'ready' || c.status !== 'ready') throw new Error('test configuration')
    await expect(a.chat('test')).rejects.toMatchObject({ reason: 'quota' })
    await expect(c.chat('test')).rejects.toMatchObject({ reason: 'quota' })
    await expect(b.chat('test')).resolves.toMatchObject({ text: 'result' })
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('refreshes the registry on key rotation and disable', async () => {
    for (const [key, value] of Object.entries(settings)) vi.stubEnv(key, value)
    const before = getDsigAccountAccess('alice')
    vi.stubEnv('DSIG_GATEWAY_ACCOUNTS_JSON', JSON.stringify([{ ...entries[0], key: 'rotated' }]))
    const fetch = vi.fn(async () => Response.json({ model: 'short', text: 'result', usage: {} }))
    vi.stubGlobal('fetch', fetch)
    const after = getDsigAccountAccess('alice')
    if (before.status !== 'ready' || after.status !== 'ready') throw new Error('test configuration')
    expect(after.chat).not.toBe(before.chat)
    await after.chat('test')
    expect((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].headers).toMatchObject({ Authorization: 'Bearer rotated' })
    vi.stubEnv('DSIG_GATEWAY_ENABLED', 'false')
    expect(getDsigAccountAccess('alice')).toEqual({ status: 'disabled' })
  })
})
