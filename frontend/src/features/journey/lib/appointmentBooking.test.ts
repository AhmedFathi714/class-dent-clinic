import { describe, expect, it } from 'vitest'
import type { Appointment } from '../api/journeyApi'
import { appointmentErrorMessage, isActiveFutureAppointment, slotFitsAvailableInterval } from './appointmentBooking'

const appointment = (overrides: Partial<Appointment> = {}) => ({
  plannedStartAt: '2026-10-14T10:00:00.000Z',
  journeyState: 'NOT_STARTED',
  outcome: null,
  ...overrides,
}) as Appointment

describe('isActiveFutureAppointment', () => {
  const now = Date.parse('2026-10-13T10:00:00.000Z')

  it('includes only active appointments scheduled in the future', () => {
    expect(isActiveFutureAppointment(appointment(), now)).toBe(true)
    expect(isActiveFutureAppointment(appointment({ journeyState: 'COMPLETED' }), now)).toBe(false)
    expect(isActiveFutureAppointment(appointment({ outcome: 'CANCELLED' }), now)).toBe(false)
    expect(isActiveFutureAppointment(appointment({ plannedStartAt: '2026-10-13T09:00:00.000Z' }), now)).toBe(false)
  })
})

describe('slotFitsAvailableInterval', () => {
  const intervals = [{ start: '2026-10-13T11:00:00.000Z', end: '2026-10-13T12:00:00.000Z' }]

  it('accepts a start inside a free interval when the full duration fits', () => {
    expect(slotFitsAvailableInterval('2026-10-13', '14:15', 30, intervals)).toBe(true)
  })

  it('rejects a start whose duration extends beyond the free interval', () => {
    expect(slotFitsAvailableInterval('2026-10-13', '14:45', 30, intervals)).toBe(false)
  })
})

describe('appointmentErrorMessage', () => {
  it('keeps overlap, stale version, and doctor availability distinct', () => {
    expect(appointmentErrorMessage('APPOINTMENT_TIME_CONFLICT', 'fallback')).toContain('الوقت اتاخد')
    expect(appointmentErrorMessage('APPOINTMENT_VERSION_CONFLICT', 'fallback')).toContain('مستخدم آخر')
    expect(appointmentErrorMessage('DOCTOR_INACTIVE', 'fallback')).toContain('الطبيب غير متاح')
  })

  it('uses the safe API fallback for unrelated errors', () => {
    expect(appointmentErrorMessage('OTHER', 'رسالة آمنة')).toBe('رسالة آمنة')
  })
})
