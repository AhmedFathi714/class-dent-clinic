import { afterEach, describe, expect, it, vi } from 'vitest'
import { AuthApiError, authApi } from './authApi'

describe('authApi refresh', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('shares one rotating refresh request across concurrent callers', async () => {
    const payload = { success: true, data: { accessToken: 'access-fixture' } }
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    const [first, second] = await Promise.all([authApi.refresh(), authApi.refresh()])

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(first).toEqual(payload.data)
    expect(second).toEqual(payload.data)
  })

  it('does not add JSON content type to a bodyless authenticated status request', async () => {
    const payload = { success: true, data: { user: {} } }
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(payload), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    vi.stubGlobal('fetch', fetchMock)

    await authApi.status('access-fixture')

    const init = fetchMock.mock.calls[0][1]
    const headers = new Headers(init?.headers)
    expect(init?.method).toBeUndefined()
    expect(init?.body).toBeUndefined()
    expect(headers.get('Content-Type')).toBeNull()
    expect(headers.get('Authorization')).toBe('Bearer access-fixture')
  })

  it('preserves JSON content type together with caller-supplied authorization headers', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetchMock)

    await authApi.changeOwnPassword('access-fixture', 'old-password', 'new-password')

    const init = fetchMock.mock.calls[0][1]
    const headers = new Headers(init?.headers)
    expect(headers.get('Content-Type')).toBe('application/json')
    expect(headers.get('Authorization')).toBe('Bearer access-fixture')
    expect(JSON.parse(String(init?.body))).toEqual({
      currentPassword: 'old-password',
      newPassword: 'new-password',
    })
  })

  it('keeps JSON content type on invitation and account administration requests', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true, data: {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))
    vi.stubGlobal('fetch', fetchMock)

    await authApi.acceptInvitation('invitation-fixture', 'new-password')
    await authApi.setUserRoles('access-fixture', 'user-fixture', ['role-fixture'])

    const invitationHeaders = new Headers(fetchMock.mock.calls[0][1]?.headers)
    const administrationHeaders = new Headers(fetchMock.mock.calls[1][1]?.headers)
    expect(invitationHeaders.get('Content-Type')).toBe('application/json')
    expect(administrationHeaders.get('Content-Type')).toBe('application/json')
    expect(administrationHeaders.get('Authorization')).toBe('Bearer access-fixture')
  })

  it('sends an authenticated invited-identity correction without dropping JSON headers', async () => {
    const corrected = {
      id: 'user-fixture', username: 'corrected.user', email: 'corrected@example.invalid',
      name: 'Synthetic User', status: 'INVITED', roles: [], branches: [],
    }
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ success: true, data: corrected }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    vi.stubGlobal('fetch', fetchMock)

    await authApi.correctInvitedIdentity('access-fixture', 'user-fixture', {
      username: 'Corrected.User',
      email: 'Corrected@Example.Invalid',
    })

    const [path, init] = fetchMock.mock.calls[0]
    const headers = new Headers(init?.headers)
    expect(path).toBe('/api/auth/users/user-fixture/invited-identity')
    expect(init?.method).toBe('PATCH')
    expect(headers.get('Authorization')).toBe('Bearer access-fixture')
    expect(headers.get('Content-Type')).toBe('application/json')
    expect(JSON.parse(String(init?.body))).toEqual({
      username: 'Corrected.User',
      email: 'Corrected@Example.Invalid',
    })
  })

  it('preserves the authenticated API error contract after header merging', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      error: { code: 'AUTH_CURRENT_PASSWORD_INVALID', message: 'Current password is invalid' },
    }), { status: 400, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    const error = await authApi.changeOwnPassword('access-fixture', 'wrong-password', 'new-password').catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(AuthApiError)
    expect(error).toMatchObject({
      status: 400,
      code: 'AUTH_CURRENT_PASSWORD_INVALID',
      message: 'Current password is invalid',
    })
  })
})

describe('temporary credential handoff', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('uses an authenticated POST body and returns the one-time response without putting secrets in the URL', async () => {
    const payload = { temporaryPassword: 'synthetic-one-time-value', expiresAt: '2026-11-20T00:00:00.000Z' }
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ success: true, data: payload })))
    vi.stubGlobal('fetch', fetchMock)
    const result = await authApi.issueTemporaryCredential('test-token', 'staff-id', { identityVerified: true, handoffConfirmed: true, reason: 'Synthetic verified handoff' })
    expect(result).toEqual(payload)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/auth/users/staff-id/temporary-credential')
    expect(init.method).toBe('POST')
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer test-token')
    expect(new Headers(init.headers).get('Content-Type')).toBe('application/json')
    expect(JSON.parse(init.body)).toEqual({ identityVerified: true, handoffConfirmed: true, reason: 'Synthetic verified handoff' })
  })
})
