export type FinancialRecoveryResourceType = 'PATIENT' | 'SUPPLIER' | 'BRANCH'
export type FinancialRecoveryStatus = 'OPEN' | 'COMPLETED' | 'DISCARDED'

export interface FinancialRecoveryEnvelope {
  id: string
  resourceType: FinancialRecoveryResourceType
  resourceId: string
  branchId: string
  operationType: string
  context: Record<string, unknown>
  summary: Record<string, unknown>
  status: FinancialRecoveryStatus
  createdAt: string
  expiresAt: string
  expired: boolean
}

export interface FinancialRecoveryCreateInput {
  recoveryId: string
  resourceType: FinancialRecoveryResourceType
  resourceId?: string
  operationType: string
  context?: Record<string, unknown>
  command: Record<string, unknown>
}

export class FinancialRecoveryApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) { super(message) }
}

async function request<T>(token: string, path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/financial-recovery-envelopes${path}`, {
    ...init,
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...init?.headers },
  })
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { error?: { code?: string; message?: string } }
    throw new FinancialRecoveryApiError(body.error?.message ?? 'تعذر الوصول لمسودة الاسترجاع المالي.', response.status, body.error?.code)
  }
  return ((await response.json()) as { data: T }).data
}

export const financialRecoveryApi = {
  list: (token: string) => request<FinancialRecoveryEnvelope[]>(token, ''),
  get: (token: string, id: string) => request<FinancialRecoveryEnvelope>(token, `/${encodeURIComponent(id)}`),
  create: (token: string, input: FinancialRecoveryCreateInput) => request<FinancialRecoveryEnvelope>(token, '', { method: 'POST', body: JSON.stringify(input) }),
  verify: (token: string, id: string) => request<{ envelope: FinancialRecoveryEnvelope; outcome: Record<string, unknown> }>(token, `/${encodeURIComponent(id)}/verify`, { method: 'POST' }),
  execute: (token: string, id: string) => request<{ envelope: FinancialRecoveryEnvelope; outcome: Record<string, unknown> }>(token, `/${encodeURIComponent(id)}/execute`, { method: 'POST' }),
  restore: async (token: string, locatorIds: string[]) => {
    const [open, located] = await Promise.all([
      request<FinancialRecoveryEnvelope[]>(token, ''),
      Promise.all(locatorIds.map((id) => request<FinancialRecoveryEnvelope>(token, `/${encodeURIComponent(id)}`).catch((error) => {
        if (error instanceof FinancialRecoveryApiError && error.status === 404) return null
        throw error
      }))),
    ])
    return [...new Map([...open, ...located.filter((row): row is FinancialRecoveryEnvelope => Boolean(row))].map((row) => [row.id, row])).values()]
  },
}
