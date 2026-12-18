import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateOtpAuthUri, verifyTwoFactorToken } from '@/lib/two-factor'

// Public RFC 6238 SHA-1 test vector (not an account secret).
const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'

afterEach(() => vi.useRealTimers())

describe('TOTP service with real otplib crypto', () => {
  it('accepts the six-digit RFC 6238 vector and rejects an incorrect token', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(59_000))
    expect(await verifyTwoFactorToken('287082', secret)).toBe(true)
    expect(await verifyTwoFactorToken('287083', secret)).toBe(false)
    expect(await verifyTwoFactorToken('invalid', secret)).toBe(false)
  })

  it('creates an enrollment URI with the intended issuer, identity and secret', () => {
    const uri = new URL(generateOtpAuthUri('mfa@example.test', secret))
    expect(uri.protocol).toBe('otpauth:')
    expect(uri.hostname).toBe('totp')
    expect(decodeURIComponent(uri.pathname)).toBe('/DataSphere:mfa@example.test')
    expect(uri.searchParams.get('issuer')).toBe('DataSphere')
    expect(uri.searchParams.get('secret')).toBe(secret)
  })
})
