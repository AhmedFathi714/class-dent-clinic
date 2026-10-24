import { afterEach, describe, expect, it, vi } from 'vitest'
import { patientApi, PatientApiError } from './patientApi'
import type { DuplicateCandidate } from '../model/types'

function response(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }))
}

describe('patientApi', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('sends search, pagination and status to the real patient endpoint', async () => {
    const fetchMock = vi.fn<typeof fetch>(() => response({ success: true, data: { items: [], page: 2, limit: 15, total: 0, totalPages: 0 } }))
    vi.stubGlobal('fetch', fetchMock)
    await patientApi.list('token', { q: 'أحمد', page: 2, limit: 15, status: 'ACTIVE' })
    expect(fetchMock).toHaveBeenCalledWith('/api/patients?page=2&limit=15&q=%D8%A3%D8%AD%D9%85%D8%AF&status=ACTIVE', expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'Bearer token' }),
    }))
  })

  it('preserves structured duplicate candidates from a 409 response', async () => {
    const duplicateCandidates: DuplicateCandidate[] = [{ patient: { id: 'p1', fileNumber: 'CD-000001', fullName: 'أحمد علي', phone: '0100', dateOfBirth: null }, reasons: ['SAME_PHONE'] }]
    vi.stubGlobal('fetch', vi.fn(() => response({ error: { code: 'POSSIBLE_PATIENT_DUPLICATE', details: { duplicateCandidates } } }, 409)))
    await expect(patientApi.create('token', { fullName: 'أحمد علي', phone: '0100' })).rejects.toMatchObject<Partial<PatientApiError>>({
      status: 409,
      code: 'POSSIBLE_PATIENT_DUPLICATE',
      details: { duplicateCandidates },
    })
  })

  it('sends explicit duplicate override only when requested', async () => {
    const fetchMock = vi.fn<typeof fetch>(() => response({ success: true, data: { patient: { id: 'p2' }, duplicateCandidates: [] } }, 201))
    vi.stubGlobal('fetch', fetchMock)
    await patientApi.create('token', { fullName: 'أحمد علي', phone: '0100', allowPossibleDuplicate: true })
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toMatchObject({ allowPossibleDuplicate: true })
  })

  it('loads paginated administrative history', async () => {
    const fetchMock = vi.fn<typeof fetch>(() => response({ success: true, data: { items: [], page: 2, limit: 10, total: 0, totalPages: 0 } }))
    vi.stubGlobal('fetch', fetchMock)
    await patientApi.history('token', 'patient-id', 2, 10)
    expect(fetchMock.mock.calls[0][0]).toBe('/api/patients/patient-id/history?page=2&limit=10')
  })
})
