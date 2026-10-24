import { describe, expect, it } from 'vitest'
import type { Permission } from '../../../shared/types/auth'
import { notificationDestination } from './notificationDestination'

describe('notificationDestination', () => {
  const permissions = new Set<Permission>(['inventory.view', 'followups.manage'])
  const can = (permission: Permission) => permissions.has(permission)

  it('returns permission-safe operational destinations', () => {
    expect(notificationDestination('system:low-stock', can)).toBe('/inventory')
    expect(notificationDestination('system:followups-overdue', can)).toBe('/call-center/followups?due=overdue')
    expect(notificationDestination('system:followups-actionable', can)).toBe('/call-center/followups?queue=actionable')
  })

  it('does not expose actions the user cannot open', () => {
    expect(notificationDestination('system:pending-finance', can)).toBeNull()
    expect(notificationDestination('announcement-id', can)).toBeNull()
    expect(notificationDestination('system:followups-unassigned', can)).toBeNull()
  })

  it('opens the complete unassigned queue for an authorized owner', () => {
    const ownerCan = (permission: Permission) => permission === 'followups.assign'
    expect(notificationDestination('system:followups-unassigned', ownerCan)).toBe('/call-center/followups?assignment=unassigned')
  })
})
