import type { UserRole } from '../../../shared/types/auth'

const SAFE_PREFIXES: Partial<Record<UserRole, readonly string[]>> = {
  DOCTOR: ['/doctor'],
  RECEPTION: ['/reception', '/patients'],
  CALL_CENTER: ['/call-center'],
  OWNER: ['/dashboard', '/patients', '/reception', '/call-center', '/doctors'],
}

const FALLBACKS: Partial<Record<UserRole, string>> = {
  DOCTOR: '/doctor',
  RECEPTION: '/reception/today',
  CALL_CENTER: '/call-center',
  OWNER: '/patients',
}

export function patientReturnPath(returnTo: unknown, roles: readonly UserRole[]) {
  const role = roles.find((value) => SAFE_PREFIXES[value])
  const fallback = (role && FALLBACKS[role]) || '/dashboard'
  if (!role || typeof returnTo !== 'string' || !returnTo.startsWith('/') || returnTo.startsWith('//')) return fallback

  const allowed = SAFE_PREFIXES[role] ?? []
  return allowed.some((prefix) => returnTo === prefix || returnTo.startsWith(`${prefix}/`) || returnTo.startsWith(`${prefix}?`))
    ? returnTo
    : fallback
}
