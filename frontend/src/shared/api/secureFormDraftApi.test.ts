import { afterEach, describe, expect, it, vi } from 'vitest'
import { secureFormDraftApi } from './secureFormDraftApi'

describe('secureFormDraftApi', () => {
  afterEach(() => vi.restoreAllMocks())

  it('stores a scoped draft through the authenticated Backend without browser storage', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ data: { kind: 'PATIENT_CREATE', scopeKey: 'patient:new', branchId: 'branch-1', payload: { form: {} } } }), { status: 200, headers: { 'Content-Type': 'application/json' } }))

    await secureFormDraftApi.save('token', 'PATIENT_CREATE', 'patient:new', 'branch-1', { form: {}, registrationBranchId: 'branch-1', idempotencyKey: 'idem-12345678' })

    expect(fetchMock).toHaveBeenCalledWith('/api/form-drafts/PATIENT_CREATE/patient%3Anew', expect.objectContaining({ method: 'PUT', credentials: 'include' }))
    expect(JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))).toEqual({ branchId: 'branch-1', payload: { form: {}, registrationBranchId: 'branch-1', idempotencyKey: 'idem-12345678' } })
  })

  it('removes only the temporary draft after successful business persistence', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ data: { removed: true } }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    await secureFormDraftApi.remove('token', 'APPOINTMENT_CREATE', 'appointment:RECEPTION:new')
    expect(fetchMock).toHaveBeenCalledWith('/api/form-drafts/APPOINTMENT_CREATE/appointment%3ARECEPTION%3Anew', expect.objectContaining({ method: 'DELETE' }))
  })
})
