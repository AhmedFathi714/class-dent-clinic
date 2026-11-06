export type SecureDraftKind = 'APPOINTMENT_CREATE' | 'APPOINTMENT_RESCHEDULE' | 'PATIENT_CREATE'
export interface SecureFormDraft<T extends Record<string, unknown>> { kind: SecureDraftKind; scopeKey: string; branchId: string | null; payload: T; updatedAt: string; expiresAt: string }

async function request<T>(token: string, kind: SecureDraftKind, scopeKey: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/form-drafts/${kind}/${encodeURIComponent(scopeKey)}`, { ...init, credentials: 'include', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...init?.headers } })
  if (!response.ok) throw new Error('تعذر حفظ المسودة الآمنة.')
  const body = await response.json() as { data: T }
  return body.data
}

export const secureFormDraftApi = {
  get: <T extends Record<string, unknown>>(token: string, kind: SecureDraftKind, scopeKey: string) => request<SecureFormDraft<T> | null>(token, kind, scopeKey),
  save: <T extends Record<string, unknown>>(token: string, kind: SecureDraftKind, scopeKey: string, branchId: string | null, payload: T) => request<SecureFormDraft<T>>(token, kind, scopeKey, { method: 'PUT', body: JSON.stringify({ branchId, payload }) }),
  remove: (token: string, kind: SecureDraftKind, scopeKey: string) => request<{ removed: true }>(token, kind, scopeKey, { method: 'DELETE' }),
}
