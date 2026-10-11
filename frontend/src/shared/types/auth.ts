export const ROLES = ['OWNER', 'RECEPTION', 'CALL_CENTER', 'DOCTOR'] as const

export type UserRole = (typeof ROLES)[number]
export type UserStatus = 'INVITED' | 'ACTIVE' | 'LOCKED' | 'DISABLED'

export const PERMISSIONS = [
  'patients.view',
  'patients.search',
  'patients.create',
  'patients.view_clinical',
  'appointments.view',
  'appointments.create',
  'appointments.reschedule',
  'appointments.cancel',
  'appointments.check_in',
  'finance.payment.create',
  'finance.expense.create',
  'finance.today.view',
  'finance.history.view',
  'finance.transaction.void',
  'clinical.visit.view',
  'clinical.visit.create',
  'clinical.visit.edit',
  'treatment_plan.manage',
  'followups.manage',
  'followup.request',
  'inventory.view',
  'inventory.adjust',
  'reports.view',
  'users.manage',
  'settings.manage',
] as const

export type Permission = (typeof PERMISSIONS)[number]

export interface CurrentUser {
  id: string
  username: string
  email: string
  name: string
  initials: string
  status: UserStatus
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
  user: Pick<CurrentUser, 'id' | 'username' | 'email' | 'name' | 'initials' | 'status'>
  clinic: CurrentUser['clinic']
  branches: CurrentUser['branches']
  roles: UserRole[]
  permissions: Permission[]
  accessToken?: string
}
