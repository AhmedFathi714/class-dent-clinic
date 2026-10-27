import { describe, expect, it } from 'vitest'
import {
  AUTHORIZATION_MAX_AGE_MS,
  authorizationFreshness,
  type AuthorizationFreshness,
  type AuthorizationFreshnessEvent,
} from './authorizationFreshness'

describe('authorizationFreshness', () => {
  const verified = (at = 1_000): AuthorizationFreshness => ({ status: 'VERIFIED', lastVerifiedAt: at })

  it('does not extend authorization freshness after a transient failure', () => {
    expect(authorizationFreshness(verified(), { type: 'TRANSIENT_FAILURE', at: 4_000 })).toEqual({
      status: 'TEMPORARILY_UNAVAILABLE',
      lastVerifiedAt: 1_000,
    })
  })

  it('blocks private content at the eight-second authorization age limit', () => {
    expect(authorizationFreshness(verified(), {
      type: 'CLOCK',
      at: 1_000 + AUTHORIZATION_MAX_AGE_MS,
    })).toEqual({ status: 'STALE_BLOCKED', lastVerifiedAt: 1_000 })
  })

  it('recovers only after a successful server verification', () => {
    const blocked: AuthorizationFreshness = { status: 'STALE_BLOCKED', lastVerifiedAt: 1_000 }
    expect(authorizationFreshness(blocked, { type: 'TRANSIENT_FAILURE', at: 12_000 }).status).toBe('STALE_BLOCKED')
    expect(authorizationFreshness(blocked, { type: 'VERIFIED', at: 12_100 })).toEqual({
      status: 'VERIFIED',
      lastVerifiedAt: 12_100,
    })
  })

  it('marks a confirmed 401/403 as revoked', () => {
    expect(authorizationFreshness(verified(), { type: 'REVOKED', at: 2_000 }).status).toBe('REVOKED')
  })

  it('blocks private content while a foreground authorization check is pending', () => {
    const event = { type: 'BEGIN_FOREGROUND_REVALIDATION', at: 2_000 } as AuthorizationFreshnessEvent

    expect(authorizationFreshness(verified(), event)).toEqual({
      status: 'FOREGROUND_BLOCKED',
      lastVerifiedAt: 1_000,
    })
  })

  it('keeps private content blocked until a foreground check succeeds', () => {
    const blocked = authorizationFreshness(verified(), {
      type: 'BEGIN_FOREGROUND_REVALIDATION',
      at: 2_000,
    })

    expect(authorizationFreshness(blocked, { type: 'TRANSIENT_FAILURE', at: 2_100 }).status).toBe(
      'FOREGROUND_BLOCKED',
    )
    expect(authorizationFreshness(blocked, { type: 'BEGIN_REVALIDATION', at: 2_200 }).status).toBe(
      'FOREGROUND_BLOCKED',
    )
  })
})
