import { afterEach, describe, expect, it, vi } from 'vitest'
import { doctorApi, employeeApi } from './teamApi'

function response(data: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify({ success: true, data }), { status, headers: { 'Content-Type': 'application/json' } }))
}

describe('team APIs', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('creates employees through the Employee API and never the removed Auth user endpoint', async () => {
    const fetchMock = vi.fn<typeof fetch>(() => response({ employee: { id: 'employee-1' } }, 201))
    vi.stubGlobal('fetch', fetchMock)

    await employeeApi.create('token', {
      fullName: 'موظف تجريبي',
      workBranchIds: ['branch-1'],
      email: 'employee@example.test',
      username: 'employee',
      roleIds: ['role-1'],
      accessBranchIds: ['branch-1'],
    })

    expect(fetchMock.mock.calls[0][0]).toBe('/api/employees')
    expect(fetchMock.mock.calls[0][0]).not.toBe('/api/auth/users')
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'POST' })
  })

  it('uses an explicit DoctorProfile action after an Employee exists', async () => {
    const fetchMock = vi.fn<typeof fetch>(() => response({ id: 'doctor-1', employeeId: 'employee-1' }, 201))
    vi.stubGlobal('fetch', fetchMock)

    await doctorApi.create('token', 'employee-1', 'تقويم الأسنان')

    expect(fetchMock.mock.calls[0][0]).toBe('/api/doctors')
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ employeeId: 'employee-1', specialty: 'تقويم الأسنان' })
  })
})
