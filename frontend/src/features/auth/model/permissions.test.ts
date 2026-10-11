import { describe, expect, it } from 'vitest'
import { hasAnyPermission, hasPermission } from './permissions'

describe('permission helpers', () => {
  const userPermissions = ['patients.view', 'appointments.view'] as const

  it('checks a single permission', () => {
    expect(hasPermission(userPermissions, 'patients.view')).toBe(true)
    expect(hasPermission(userPermissions, 'users.manage')).toBe(false)
  })

  it('allows a navigation item when any required permission matches', () => {
    expect(hasAnyPermission(userPermissions, ['patients.search', 'patients.view'])).toBe(true)
    expect(hasAnyPermission(userPermissions, ['inventory.view', 'reports.view'])).toBe(false)
  })

  it('allows public shell items without a permission requirement', () => {
    expect(hasPermission(userPermissions)).toBe(true)
    expect(hasAnyPermission(userPermissions)).toBe(true)
  })
})
