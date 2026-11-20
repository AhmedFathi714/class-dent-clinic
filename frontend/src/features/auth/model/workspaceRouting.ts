import type { Permission, UserRole } from '../../../shared/types/auth'

export interface WorkspaceDefinition {
  id: UserRole
  label: string
  path: string
}

const WORKSPACES: Array<WorkspaceDefinition & { permissions: readonly Permission[] }> = [
  { id: 'OWNER', label: 'الإدارة', path: '/dashboard', permissions: ['reports.view'] },
  { id: 'RECEPTION', label: 'الاستقبال', path: '/reception/today', permissions: ['appointments.view', 'appointments.check_in'] },
  { id: 'CALL_CENTER', label: 'خدمة العملاء', path: '/call-center', permissions: ['followups.manage', 'appointments.create'] },
  { id: 'CONFIRMATION_AGENT', label: 'تأكيد المواعيد', path: '/call-center?section=confirmations', permissions: ['appointments.communication.manage'] },
  { id: 'DOCTOR', label: 'الطبيب', path: '/doctor', permissions: ['visits.view', 'visits.start'] },
  { id: 'FINANCE_VIEWER', label: 'المراجعة المالية', path: '/finance/viewer', permissions: ['finance.viewer.read'] },
]

export const workspaceSessionKey = (userId: string) => `classdent:active-workspace:${userId}`

export function availableWorkspaces(roles: readonly UserRole[], permissions: readonly Permission[]): WorkspaceDefinition[] {
  return WORKSPACES
    .filter((workspace) => roles.includes(workspace.id) && workspace.permissions.every((permission) => permissions.includes(permission)))
    .map(({ id, label, path }) => ({ id, label, path }))
}

export function resolveActiveWorkspace(
  roles: readonly UserRole[],
  permissions: readonly Permission[],
  selected: string | null,
) {
  const available = availableWorkspaces(roles, permissions)
  const explicitSelection = available.find((workspace) => workspace.id === selected)
  if (explicitSelection) return explicitSelection
  return available.length === 1 ? available[0] : null
}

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
  activeWorkspacePath?: string,
) {
  if (previousScopeKey === currentScopeKey) return null
  return activeWorkspacePath ?? defaultWorkspace(permissions)
}
