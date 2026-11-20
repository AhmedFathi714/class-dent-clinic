import type { AuthResponse, CurrentUser } from '../../../shared/types/auth'

interface ApiEnvelope<T> {
  success: boolean
  data: T
}

interface ApiErrorEnvelope {
  error?: { code?: string; message?: string }
}

export interface ManagedUser {
  onboardingMethod?: 'TEMPORARY_PASSWORD' | 'INVITATION' | null
  canResendInvitation?: boolean
  mustChangePassword?: boolean
  temporaryPasswordExpiresAt?: string | null
  id: string
  username: string
  email: string | null
  name: string
  status: 'INVITED' | 'ACTIVE' | 'LOCKED' | 'DISABLED'
  roles: Array<{ id: string; code: string }>
  branches: Array<{ id: string; name: string }>
}

export interface AccountReferenceData {
  emailDeliveryMode: 'MANUAL_ONLY' | 'SMTP'
  roles: Array<{ id: string; code: string; name: string }>
  branches: Array<{ id: string; name: string }>
}

export interface ActiveSession {
  id: string
  device: string
  browser: string
  createdAt: string
  lastActiveAt: string
  expiresAt: string
}

export class AuthApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers)
  if (typeof init?.body === 'string' && !headers.has('Content-Type')) {
    try {
      JSON.parse(init.body)
      headers.set('Content-Type', 'application/json')
    } catch {
      // Preserve the browser's default content type for non-JSON string bodies.
    }
  }
  const response = await fetch(`/api/auth${path}`, {
    ...init,
    credentials: 'include',
    headers,
  })

  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as ApiErrorEnvelope
    throw new AuthApiError(response.status, body.error?.code ?? 'REQUEST_FAILED', body.error?.message ?? 'تعذر إتمام الطلب')
  }
  if (response.status === 204) return undefined as T
  return ((await response.json()) as ApiEnvelope<T>).data
}

export function toCurrentUser(payload: Omit<AuthResponse, 'accessToken'> | AuthResponse): CurrentUser {
  return {
    ...payload.user,
    clinic: payload.clinic,
    branches: payload.branches,
    roles: payload.roles,
    permissions: payload.permissions,
  }
}

let refreshInFlight: Promise<AuthResponse> | null = null
function refreshSession() {
  if (!refreshInFlight) {
    refreshInFlight = request<AuthResponse>('/refresh', { method: 'POST' })
      .finally(() => { refreshInFlight = null })
  }
  return refreshInFlight
}

export const authApi = {
  issueTemporaryCredential: (accessToken: string, userId: string, input: { identityVerified: boolean; handoffConfirmed: boolean; reason: string }) => request<{ temporaryPassword: string; expiresAt: string }>(`/users/${userId}/temporary-credential`, {
    method: 'POST', headers: { Authorization: `Bearer ${accessToken}` }, body: JSON.stringify(input), cache: 'no-store',
  }),
  login: (identifier: string, password: string) => request<AuthResponse>('/login', {
    method: 'POST',
    body: JSON.stringify({ identifier, password }),
  }),
  refresh: refreshSession,
  me: (accessToken: string) => request<Omit<AuthResponse, 'accessToken'>>('/me', {
    headers: { Authorization: `Bearer ${accessToken}` },
  }),
  status: (accessToken: string, signal?: AbortSignal) => request<Omit<AuthResponse, 'accessToken'>>('/status', {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal,
  }),
  logout: (accessToken: string) => request<void>('/logout', { method: 'POST', headers: { Authorization: `Bearer ${accessToken}` } }),
  acceptInvitation: (token: string, password: string) => request<void>('/invitations/accept', {
    method: 'POST',
    body: JSON.stringify({ token, password }),
  }),
  requestForgotPassword: (email: string) => request<{ message: string }>('/forgot-password', {
    method: 'POST',
    body: JSON.stringify({ email }),
  }),
  completePasswordReset: (token: string, password: string) => request<void>('/reset-password', {
    method: 'POST',
    body: JSON.stringify({ token, password }),
  }),
  changeOwnPassword: (accessToken: string, currentPassword: string, newPassword: string) => request<void>('/change-password', {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({ currentPassword, newPassword }),
  }),
  listActiveSessions: (accessToken: string, userId: string) => request<ActiveSession[]>(`/users/${userId}/sessions`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  }),
  terminateSession: (accessToken: string, userId: string, sessionId: string) => request<void>(`/users/${userId}/sessions/${sessionId}`, {
    method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` },
  }),
  accountReferenceData: (accessToken: string) => request<AccountReferenceData>('/account-reference-data', { headers: { Authorization: `Bearer ${accessToken}` } }),
  setUserStatus: (accessToken: string, userId: string, enabled: boolean) => request<ManagedUser>(`/users/${userId}/status`, {
    method: 'PATCH', headers: { Authorization: `Bearer ${accessToken}` }, body: JSON.stringify({ enabled }),
  }),
  setUserRoles: (accessToken: string, userId: string, roleIds: string[]) => request<ManagedUser>(`/users/${userId}/roles`, {
    method: 'PUT', headers: { Authorization: `Bearer ${accessToken}` }, body: JSON.stringify({ roleIds }),
  }),
  setUserBranches: (accessToken: string, userId: string, branchIds: string[]) => request<ManagedUser>(`/users/${userId}/branches`, {
    method: 'PUT', headers: { Authorization: `Bearer ${accessToken}` }, body: JSON.stringify({ branchIds }),
  }),
  resendInvitation: (accessToken: string, userId: string) => request<void>(`/users/${userId}/invitation`, {
    method: 'POST', headers: { Authorization: `Bearer ${accessToken}` },
  }),
  correctInvitedIdentity: (accessToken: string, userId: string, input: { username?: string; email?: string }) => request<ManagedUser>(`/users/${userId}/invited-identity`, {
    method: 'PATCH', headers: { Authorization: `Bearer ${accessToken}` }, body: JSON.stringify(input),
  }),
  adminRequestPasswordReset: (accessToken: string, userId: string) => request<void>(`/users/${userId}/password-reset`, {
    method: 'POST', headers: { Authorization: `Bearer ${accessToken}` },
  }),
}
