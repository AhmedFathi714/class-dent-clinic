import { describe, expect, it } from 'vitest'
import { accessTokenExpiryMs } from './tokenExpiry'

function token(payload: object) {
  const encoded = btoa(JSON.stringify(payload)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_')
  return `header.${encoded}.signature`
}

describe('accessTokenExpiryMs', () => {
  it('reads the JWT exp claim without relying on token contents elsewhere', () => {
    expect(accessTokenExpiryMs(token({ exp: 1_700_000_000 }))).toBe(1_700_000_000_000)
  })

  it('returns null for malformed tokens or missing exp', () => {
    expect(accessTokenExpiryMs('invalid')).toBeNull()
    expect(accessTokenExpiryMs(token({ sub: 'fixture-user' }))).toBeNull()
  })
})
