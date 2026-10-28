import { describe, expect, it } from 'vitest'
import { appointmentReference, matchesReceptionAppointment } from './receptionAppointmentSearch'

const first = {
  id: '11111111-1111-4111-8111-111111111111',
  patientName: 'سارة محمد',
  fileNumber: 'CD-000101',
  phone: '0101 234 5678',
}

const second = {
  id: '22222222-2222-4222-8222-222222222222',
  patientName: 'سارة محمد',
  fileNumber: null,
  phone: '0101 234 5678',
}

describe('Reception appointment identity search', () => {
  it('keeps patients with the same name and phone as separate matches', () => {
    expect([first, second].filter((item) => matchesReceptionAppointment(item, '01012345678'))).toEqual([first, second])
  })

  it('finds one appointment by file number or its displayed reference', () => {
    expect([first, second].filter((item) => matchesReceptionAppointment(item, 'CD-000101'))).toEqual([first])
    expect(appointmentReference(second.id)).toBe('APT-22222222')
    expect([first, second].filter((item) => matchesReceptionAppointment(item, 'APT-22222222'))).toEqual([second])
  })

  it('matches Arabic patient names without merging records', () => {
    expect([first, second].filter((item) => matchesReceptionAppointment(item, 'سارة'))).toHaveLength(2)
  })
})
