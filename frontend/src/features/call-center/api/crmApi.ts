export type LeadStatus = 'NEW' | 'ACTIVE' | 'CONVERTED' | 'CLOSED'
export type LeadChannel = 'CALL' | 'WHATSAPP'
export type LeadOutcome = 'BOOKED' | 'NO_ANSWER' | 'NO_BOOKING' | 'FOLLOW_UP_REQUIRED' | 'DO_NOT_CONTACT'

export interface Lead {
  id: string
  branchId: string
  fullName: string
  phone: string
  normalizedPhone: string
  secondaryPhone: string | null
  email: string | null
  acquisitionSource: string
  acquisitionNote: string | null
  status: LeadStatus
  assignedEmployeeId: string | null
  assignedEmployeeName: string | null
  latestOutcome: LeadOutcome | null
  latestCommunicationAt: string | null
  patientId: string | null
  convertedAt: string | null
  closedReason: string | null
  doNotContact: boolean
  contactRestricted: boolean
  contactRestrictionReason: 'DO_NOT_CONTACT' | 'IDENTITY_UNVERIFIED' | 'IDENTITY_AMBIGUOUS' | null
  identityVerified: boolean
  nextFollowUpAt: string | null
  followUpReason: string | null
  version: number
  createdAt: string
  updatedAt: string
}

export interface LeadCommunication {
  id: string
  leadId: string
  channel: LeadChannel
  direction: 'INBOUND' | 'OUTBOUND'
  outcome: LeadOutcome
  reason: string | null
  note: string | null
  nextFollowUpAt: string | null
  appointmentId: string | null
  occurredAt: string
}

export interface RecognitionItem {
  kind: 'LEAD' | 'PATIENT'
  id: string
  fullName: string
  phone: string
  displayReference: string | null
  dateOfBirth: string | null
  branchId: string | null
  status: string
  contactRestricted: boolean
}

export interface LeadDuplicateCandidate {
  type: 'LEAD' | 'PATIENT'
  id: string
  displayReference: string | null
  fullName: string
  phone: string
  reasons: Array<'SAME_PHONE' | 'SAME_NAME'>
}

export interface LeadAssignee {
  id: string
  name: string
  branchIds: string[]
}

export class CrmApiError extends Error {
  constructor(public readonly status: number, public readonly code: string, public readonly details?: Record<string, unknown>) {
    super(code)
  }
}

interface Envelope<T> { success: boolean; data: T }

async function request<T>(token: string, path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/crm${path}`, {
    ...init,
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...init?.headers },
  })
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { error?: { code?: string; details?: Record<string, unknown> } }
    if (response.status === 401) window.dispatchEvent(new Event('classdent:session-expired'))
    throw new CrmApiError(response.status, body.error?.code ?? 'CRM_REQUEST_FAILED', body.error?.details)
  }
  return ((await response.json()) as Envelope<T>).data
}

export const crmApi = {
  list: (token: string, input: { search?: string; status?: LeadStatus; followUp?: 'UPCOMING' | 'OVERDUE'; page?: number; limit?: number }) => {
    const query = new URLSearchParams({ page: String(input.page ?? 1), limit: String(input.limit ?? 20) })
    if (input.search) query.set('search', input.search)
    if (input.status) query.set('status', input.status)
    if (input.followUp) query.set('followUp', input.followUp)
    return request<{ items: Lead[]; page: number; limit: number; total: number; totalPages: number }>(token, `/leads?${query}`)
  },
  assignees: (token: string) => request<LeadAssignee[]>(token, '/lead-assignees'),
  get: (token: string, id: string) => request<{ lead: Lead; communications: LeadCommunication[] }>(token, `/leads/${id}`),
  create: (token: string, input: Record<string, unknown>) => request<{ lead: Lead; duplicateCandidates: LeadDuplicateCandidate[] }>(token, '/leads', { method: 'POST', body: JSON.stringify(input) }),
  update: (token: string, id: string, input: Record<string, unknown>) => request<Lead>(token, `/leads/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),
  communicate: (token: string, id: string, input: Record<string, unknown>) => request<{ lead: Lead; communication: LeadCommunication }>(token, `/leads/${id}/communications`, { method: 'POST', body: JSON.stringify(input) }),
  close: (token: string, id: string, reason: string, expectedVersion: number) => request<Lead>(token, `/leads/${id}/close`, { method: 'POST', body: JSON.stringify({ reason, expectedVersion }) }),
  reopen: (token: string, id: string, expectedVersion: number) => request<Lead>(token, `/leads/${id}/reopen`, { method: 'POST', body: JSON.stringify({ expectedVersion }) }),
  convert: (token: string, id: string, input: Record<string, unknown>) => request<{ lead: Lead; patient: { id: string; fileNumber: string | null; fullName: string; phone: string; status: string } }>(token, `/leads/${id}/convert`, { method: 'POST', body: JSON.stringify(input) }),
  bookLead: (token: string, id: string, input: Record<string, unknown>) => request<{ lead: Lead; patient: { id: string; fileNumber: string | null; fullName: string; phone: string; status: string }; appointment: { id: string } & Record<string, unknown>; communication: LeadCommunication }>(token, `/leads/${id}/book`, { method: 'POST', body: JSON.stringify(input) }),
  recognize: (token: string, input: { query: string; branchId?: string }) => {
    const query = new URLSearchParams({ query: input.query })
    if (input.branchId) query.set('branchId', input.branchId)
    return request<{ items: RecognitionItem[]; requiresIdentityConfirmation: boolean }>(token, `/recognition?${query}`)
  },
  restoreContactConsent: (token: string, id: string, input: Record<string, unknown>) => request<Record<string, unknown>>(token, `/leads/${id}/contact-consent/restore`, { method: 'POST', body: JSON.stringify(input) }),
}
