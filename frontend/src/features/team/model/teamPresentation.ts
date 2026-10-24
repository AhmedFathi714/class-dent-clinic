import type { Employee } from './types'
export type TeamFilter = 'ALL' | 'DOCTORS' | 'RECEPTION' | 'CALL_CENTER' | 'OWNER' | 'INACTIVE'
export function matchesTeamFilter(employee: Employee, doctorEmployeeIds: Set<string>, filter: TeamFilter) {
  if (filter === 'INACTIVE') return employee.employmentStatus === 'INACTIVE'
  if (employee.employmentStatus !== 'ACTIVE') return false
  if (filter === 'ALL') return true
  if (filter === 'DOCTORS') return doctorEmployeeIds.has(employee.id)
  const role = filter === 'OWNER' ? 'OWNER' : filter
  return employee.account?.roles.some((item) => item.code === role) ?? false
}
export function calculateAge(dateOfBirth: string | null, now = new Date()) {
  if (!dateOfBirth) return null
  const date = new Date(`${dateOfBirth}T00:00:00`); let age = now.getFullYear() - date.getFullYear()
  if (now.getMonth() < date.getMonth() || (now.getMonth() === date.getMonth() && now.getDate() < date.getDate())) age -= 1
  return age
}
