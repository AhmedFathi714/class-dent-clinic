import { describe, expect, it } from 'vitest'
import { hasAnyPermission } from '../../features/auth/model/permissions'
import { NAVIGATION_ITEMS } from './navigation'

describe('reception navigation', () => {
  it('contains only the four approved reception destinations', () => {
    const receptionPermissions = [
      'appointments.view',
      'appointments.create',
      'patients.view',
      'patients.search',
      'finance.payment.create',
      'finance.expense.create',
      'finance.today.view',
    ] as const
    const labels = NAVIGATION_ITEMS
      .filter((item) => hasAnyPermission(receptionPermissions, item.permissions))
      .map((item) => item.label)

    expect(labels).toEqual(['استقبال اليوم', 'الحجوزات', 'المرضى', 'الحسابات'])
  })
})
