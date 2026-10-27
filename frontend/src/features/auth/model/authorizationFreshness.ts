export const AUTHORIZATION_MAX_AGE_MS = 8_000

export type AuthorizationFreshnessStatus =
  | 'VERIFIED'
  | 'REVALIDATING'
  | 'FOREGROUND_BLOCKED'
  | 'TEMPORARILY_UNAVAILABLE'
  | 'STALE_BLOCKED'
  | 'REVOKED'

export interface AuthorizationFreshness {
  status: AuthorizationFreshnessStatus
  lastVerifiedAt: number | null
}

export type AuthorizationFreshnessEvent =
  | { type: 'BEGIN_REVALIDATION'; at: number }
  | { type: 'BEGIN_FOREGROUND_REVALIDATION'; at: number }
  | { type: 'VERIFIED'; at: number }
  | { type: 'TRANSIENT_FAILURE'; at: number }
  | { type: 'CLOCK'; at: number }
  | { type: 'REVOKED'; at: number }

function isStale(state: AuthorizationFreshness, at: number) {
  return state.lastVerifiedAt === null || at - state.lastVerifiedAt >= AUTHORIZATION_MAX_AGE_MS
}

export function authorizationFreshness(
  state: AuthorizationFreshness,
  event: AuthorizationFreshnessEvent,
): AuthorizationFreshness {
  if (event.type === 'REVOKED') return { ...state, status: 'REVOKED' }
  if (event.type === 'VERIFIED') return { status: 'VERIFIED', lastVerifiedAt: event.at }
  if (state.status === 'REVOKED') return state
  if (isStale(state, event.at)) return { ...state, status: 'STALE_BLOCKED' }
  if (state.status === 'FOREGROUND_BLOCKED') return state
  if (event.type === 'BEGIN_FOREGROUND_REVALIDATION') return { ...state, status: 'FOREGROUND_BLOCKED' }
  if (event.type === 'BEGIN_REVALIDATION') return { ...state, status: 'REVALIDATING' }
  if (event.type === 'TRANSIENT_FAILURE') return { ...state, status: 'TEMPORARILY_UNAVAILABLE' }
  return state
}
