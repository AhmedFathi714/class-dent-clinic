import { describe, expect, it } from 'vitest'
import { PERMISSIONS, type Permission, type UserRole } from '../../shared/types/auth'
import { NAVIGATION_ITEMS } from './navigation'

function labels(role: UserRole, permissions: readonly Permission[]) { return NAVIGATION_ITEMS.filter((item) => (!item.roles || item.roles.includes(role)) && (!item.permissions || item.permissions.some((permission) => permissions.includes(permission))) && (!item.allPermissions || item.allPermissions.every((permission) => permissions.includes(permission)))).map((item) => item.label) }
describe('role-aware navigation', () => {
  it('keeps deferred inventory, supplies, HR and payroll screens out while retaining Supplier Finance', () => {
    const deferred=['مستلزمات اليوم','المخزون','الفريق','الرواتب']
    expect(labels('RECEPTION', ['inventory.request'])).toEqual([])
    for(const label of deferred)expect(labels('OWNER',PERMISSIONS)).not.toContain(label)
    expect(labels('OWNER', ['suppliers.view'])).toEqual(['الموردون'])
  })
it('shows Owner only operational V1 modules', () => { expect(labels('OWNER', PERMISSIONS)).toEqual(['مركز العمل','الرئيسية','الاستقبال','الحجوزات','المرضى','الحسابات','الكول سنتر','العملاء المحتملون','الأطباء','الموردون','التقارير','إعدادات النظام']) })
  it('keeps Reception navigation operational and excludes Doctor/Call Center', () => { expect(labels('RECEPTION',['operations.work.view','laboratory.view','appointments.view','appointments.create','appointments.check_in','patients.view','patients.search','payments.view'])).toEqual(['مركز العمل','استقبال اليوم','الحجوزات','المرضى','الحسابات']) })
  it('keeps patient search available without duplicating it in Call Center primary navigation', () => { expect(labels('CALL_CENTER',['operations.work.view','waitlist.view','followups.manage','appointments.view','appointments.create','appointments.communication.manage','patients.view','patients.search','doctor_schedules.view','leads.view'])).toEqual(['مركز العمل','شغل اليوم','العملاء المحتملون','الحجوزات','التأكيدات','المتابعات','انتظار موعد','جدول الأطباء']) })
  it('limits Confirmation Agent navigation to appointment confirmations', () => { expect(labels('CONFIRMATION_AGENT',['appointments.view','appointments.cancel','appointments.communication.view','appointments.communication.manage','contact_attempts.create','notifications.view'])).toEqual(['التأكيدات']) })
  it('shows the Doctor only connected work, today and own schedule', () => { expect(labels('DOCTOR',['operations.work.view','laboratory.view','visits.view','visits.start','patients.view','patients.search','doctor_schedules.view_own'])).toEqual(['مركز العمل','مرضاي اليوم','جدولي']) })
  it('isolates Finance Viewer to the dedicated read-only workspace', () => {
    expect(labels('FINANCE_VIEWER', ['finance.viewer.read'])).toEqual(['نظرة مالية'])
    expect(labels('FINANCE_VIEWER', ['reports.view', 'patients.view', 'payments.view'])).toEqual([])
  })
})
