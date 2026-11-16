import type { Permission } from '../../../shared/types/auth'

export function defaultWorkspace(permissions: readonly Permission[]) {
  const has = (permission: Permission) => permissions.includes(permission)
  if (has('finance.viewer.read')) return '/finance/viewer'
  if (has('reports.view')) return '/dashboard'
  if (has('visits.view') && has('visits.start')) return '/doctor'
  if (has('appointments.view') && has('appointments.check_in')) return '/reception/today'
  if (has('followups.manage') && has('appointments.create')) return '/call-center'
  if (has('appointments.communication.manage')) return '/call-center?section=confirmations'
  if (has('patients.search')) return '/patients'
  return '/unauthorized'
}

export function workspaceAfterAuthorizationTransition(
  previousScopeKey: string,
  currentScopeKey: string,
  permissions: readonly Permission[],
) {
  if (previousScopeKey === currentScopeKey) return null
  return defaultWorkspace(permissions)
}
