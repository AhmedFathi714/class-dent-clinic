import type { ManagedUser } from '../../auth/api/authApi'

export type EmploymentStatus = 'ACTIVE' | 'INACTIVE'
export interface Employee {
  id: string; clinicId: string; userId: string | null; fullName: string; phone: string | null
  dateOfBirth: string | null; hireDate: string | null; jobTitle: string | null; department: string | null
  employmentStatus: EmploymentStatus; version: number; workBranches: Array<{ id: string; name: string }>
  account: ManagedUser | null; createdAt: string; updatedAt: string
}
export interface EmployeePage { items: Employee[]; page: number; limit: number; total: number; totalPages: number }
export interface DoctorProfile { id: string; clinicId: string; employeeId: string; specialty: string | null; status: EmploymentStatus; employee: { fullName: string; employmentStatus: EmploymentStatus; workBranches: Array<{ id: string; name: string }> } }
export interface CreateEmployeeInput { onboardingMethod?: 'TEMPORARY_PASSWORD' | 'INVITATION'; fullName: string; phone?: string; dateOfBirth?: string; hireDate?: string; jobTitle?: string; department?: string; workBranchIds: string[]; email?: string; username: string; roleIds: string[]; accessBranchIds: string[] }
