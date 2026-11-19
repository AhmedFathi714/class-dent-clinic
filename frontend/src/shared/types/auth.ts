export const ROLES = ['OWNER', 'RECEPTION', 'CALL_CENTER', 'CONFIRMATION_AGENT', 'DOCTOR', 'FINANCE_VIEWER'] as const

export type UserRole = (typeof ROLES)[number]
export type UserStatus = 'INVITED' | 'ACTIVE' | 'LOCKED' | 'DISABLED'

export const PERMISSIONS = [
  'patients.view',
  'patients.search',
  'patients.create',
  'patients.update',
  'patients.deactivate',
  'patients.reactivate',
  'patients.view_clinical',
  'appointments.view',
  'appointments.create',
  'appointments.reschedule',
  'appointments.cancel',
  'appointments.outcome.correct',
  'appointments.check_in',
  'appointments.mark_waiting',
  'appointments.mark_no_show',
  'appointments.mark_left_before_seen',
  'visits.view',
  'visits.start',
  'visits.edit',
  'visits.complete',
  'checkout.complete',
  'payments.view',
  'payments.create',
  'payments.reverse',
  'payments.external_reference.correct',
  'patient_accounts.view',
  'patient_documents.list',
  'patient_documents.upload_administrative',
  'patient_documents.upload_clinical',
  'patient_documents.download_administrative',
  'patient_documents.download_clinical',
  'patient_documents.quarantine',
  'patient_documents.print_financial',
  'patient_documents.print_clinical',
  'patient_credits.create',
  'patient_credits.apply',
  'financial_adjustments.create',
  'refunds.create',
  'refunds.view',
  'expenses.view',
  'expenses.create',
  'expenses.reverse',
  'cash_movements.view',
  'cash_movements.create',
  'cash_movements.reverse',
  'cash_day.view',
  'cash_day.close',
  'finance.payment.create',
  'finance.expense.create',
  'finance.today.view',
  'finance.history.view',
  'finance.transaction.void',
  'finance.viewer.read',
  'clinical.visit.view',
  'clinical.visit.create',
  'clinical.visit.edit',
  'treatment_plan.manage',
  'treatment_plans.view',
  'treatment_plans.manage',
  'treatment_billing.activate',
  'treatment_terms.recognize',
  'followups.view',
  'followups.manage',
  'followups.assign',
  'followups.request',
  'contact_attempts.create',
  'followup.request',
  'expense_categories.view',
  'expense_categories.manage',
  'notifications.view',
  'announcements.send',
  'inventory.view',
  'inventory.manage',
  'inventory.receive',
  'inventory.adjust',
  'inventory.count',
  'inventory.request',
  'suppliers.view',
  'suppliers.manage',
  'supplier_invoices.create',
  'supplier_payments.create',
  'appointments.communication.view',
  'appointments.communication.manage',
  'cash_day.open',
  'cash_day.reopen',
  'finance_requests.view',
  'finance_requests.create',
  'finance_requests.review',
  'finance_requests.execute',
  'compensation.view',
  'compensation.manage',
  'goods_receipts.view',
  'goods_receipts.create',
  'reports.view',
  'audit.view',
  'users.manage',
  'settings.manage',
  'employees.view',
  'employees.create',
  'employees.update',
  'employees.deactivate',
  'employees.reactivate',
  'doctors.view',
  'doctors.manage',
  'services.view',
  'services.manage',
  'doctor_schedules.view',
  'doctor_schedules.view_own',
  'doctor_schedules.manage',
  'doctor_schedule_exceptions.manage',
  'operations.work.view',
  'operations.work.snooze',
  'communications.view',
  'communications.create',
  'communications.reconcile',
  'communications.preferences.manage',
  'waitlist.view',
  'waitlist.manage',
  'waitlist.contact',
  'laboratory.view',
  'laboratory.manage',
  'laboratory.review',
  'patient_links.manage',
  'leads.view',
  'leads.create',
  'leads.update',
  'leads.communicate',
  'leads.close',
  'leads.reopen',
  'leads.convert',
] as const

export type Permission = (typeof PERMISSIONS)[number]

export interface CurrentUser {
  id: string
  username: string
  email: string
  name: string
  initials: string
  status: UserStatus
  mustChangePassword?: boolean
  temporaryPasswordExpiresAt?: string | null
  roles: UserRole[]
  permissions: Permission[]
  clinic: {
    id: string
    name: string
  }
  branches: Array<{
    id: string
    name: string
  }>
}

export interface AuthResponse {
  user: Pick<CurrentUser, 'id' | 'username' | 'email' | 'name' | 'initials' | 'status' | 'mustChangePassword' | 'temporaryPasswordExpiresAt'>
  clinic: CurrentUser['clinic']
  branches: CurrentUser['branches']
  roles: UserRole[]
  permissions: Permission[]
  accessToken?: string
}
