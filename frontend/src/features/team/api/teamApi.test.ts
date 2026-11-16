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
    const headers = new Headers(fetchMock.mock.calls[0][1]?.headers)
    expect(headers.get('Content-Type')).toBe('application/json')
    expect(headers.get('Authorization')).toBe('Bearer token')
  })

  it('uses an explicit DoctorProfile action after an Employee exists', async () => {
    const fetchMock = vi.fn<typeof fetch>(() => response({ id: 'doctor-1', employeeId: 'employee-1' }, 201))
    vi.stubGlobal('fetch', fetchMock)

    await doctorApi.create('token', 'employee-1', 'تقويم الأسنان')

    expect(fetchMock.mock.calls[0][0]).toBe('/api/doctors')
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ employeeId: 'employee-1', specialty: 'تقويم الأسنان' })
  })

  it('keeps JSON and authentication headers when updating an employee account', async () => {
    const fetchMock = vi.fn<typeof fetch>(() => response({ id: 'employee-1' }))
    vi.stubGlobal('fetch', fetchMock)

    await employeeApi.update('token', 'employee-1', { fullName: 'موظف محدث' })

    expect(fetchMock.mock.calls[0][0]).toBe('/api/employees/employee-1')
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'PATCH' })
    const headers = new Headers(fetchMock.mock.calls[0][1]?.headers)
    expect(headers.get('Content-Type')).toBe('application/json')
    expect(headers.get('Authorization')).toBe('Bearer token')
  })
})
