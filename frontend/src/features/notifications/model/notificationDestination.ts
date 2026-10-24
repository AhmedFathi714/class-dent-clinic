import type { Permission } from '../../../shared/types/auth'

const DESTINATIONS: Record<string, { path: string; permission: Permission }> = {
  'system:ready-for-checkout': { path: '/reception/today', permission: 'checkout.complete' },
  'system:followups-overdue': { path: '/call-center/followups?due=overdue', permission: 'followups.manage' },
  'system:no-show-followups': { path: '/call-center/followups?reason=no-show', permission: 'followups.manage' },
  'system:followups-actionable': { path: '/call-center/followups?queue=actionable', permission: 'followups.manage' },
  'system:followups-unassigned': { path: '/call-center/followups?assignment=unassigned', permission: 'followups.assign' },
  'system:low-stock': { path: '/inventory', permission: 'inventory.view' },
  'system:cash-variance': { path: '/reception/accounts', permission: 'cash_day.view' },
  'system:pending-finance': { path: '/reception/accounts', permission: 'finance_requests.review' },
}

export function notificationDestination(id: string, can: (permission: Permission) => boolean) {
  const destination = DESTINATIONS[id]
  return destination && can(destination.permission) ? destination.path : null
}
