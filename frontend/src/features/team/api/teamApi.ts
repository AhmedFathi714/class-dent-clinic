import type { CreateEmployeeInput, DoctorProfile, Employee, EmployeePage } from '../model/types'

interface Envelope<T> { success: boolean; data: T }
interface ErrorEnvelope { error?: { code?: string; message?: string; details?: unknown } }
export class TeamApiError extends Error { constructor(public status: number, public code: string, message: string, public details?: unknown) { super(message) } }
async function request<T>(token: string, base: string, path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/${base}${path}`, { ...init, credentials: 'include', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...init?.headers } })
  if (!response.ok) { const body = await response.json().catch(() => ({})) as ErrorEnvelope; throw new TeamApiError(response.status, body.error?.code ?? 'TEAM_REQUEST_FAILED', body.error?.message ?? 'تعذر إتمام الطلب', body.error?.details) }
  return ((await response.json()) as Envelope<T>).data
}
export const employeeApi = {
  list: (token: string, search = '') => request<EmployeePage>(token, 'employees', `?page=1&limit=100${search ? `&search=${encodeURIComponent(search)}` : ''}`),
  get: (token: string, id: string) => request<Employee>(token, 'employees', `/${id}`),
  create: (token: string, input: CreateEmployeeInput) => request<{ employee: Employee }>(token, 'employees', '', { method: 'POST', body: JSON.stringify(input) }),
  update: (token: string, id: string, input: Record<string, unknown>) => request<Employee>(token, 'employees', `/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),
  deactivate: (token: string, id: string) => request<Employee>(token, 'employees', `/${id}/deactivate`, { method: 'POST', body: '{}' }),
  reactivate: (token: string, id: string) => request<Employee>(token, 'employees', `/${id}/reactivate`, { method: 'POST', body: '{}' }),
}
export const doctorApi = {
  list: (token: string, activeOnly = false) => request<DoctorProfile[]>(token, 'doctors', `?activeOnly=${activeOnly}`),
  listForEmployee: (token: string, employeeId: string) => request<DoctorProfile[]>(token, 'doctors', `?activeOnly=false&employeeId=${employeeId}`),
  create: (token: string, employeeId: string, specialty?: string) => request<DoctorProfile>(token, 'doctors', '', { method: 'POST', body: JSON.stringify({ employeeId, specialty: specialty || null }) }),
  update: (token: string, id: string, specialty: string) => request<DoctorProfile>(token, 'doctors', `/${id}`, { method: 'PATCH', body: JSON.stringify({ specialty: specialty || null }) }),
  deactivate: (token: string, id: string) => request<DoctorProfile>(token, 'doctors', `/${id}/deactivate`, { method: 'POST', body: '{}' }),
  reactivate: (token: string, id: string) => request<DoctorProfile>(token, 'doctors', `/${id}/reactivate`, { method: 'POST', body: '{}' }),
}
