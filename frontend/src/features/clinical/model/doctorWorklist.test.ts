import { describe, expect, it } from 'vitest'
import type { Appointment } from '../../journey/api/journeyApi'
import { isDoctorActiveAppointment, isDoctorReadOnlyAppointment } from './doctorWorklist'

const appointment = (journeyState: Appointment['journeyState'], outcome: Appointment['outcome'] = null) => ({
  journeyState,
  outcome,
}) as Appointment

describe('doctor worklist lifecycle grouping', () => {
  it('keeps only clinically actionable appointments in the active queue', () => {
    expect(isDoctorActiveAppointment(appointment('WAITING'))).toBe(true)
    expect(isDoctorActiveAppointment(appointment('WITH_DOCTOR'))).toBe(true)
    expect(isDoctorActiveAppointment(appointment('READY_TO_RETURN_TO_DOCTOR'))).toBe(true)
  })

  it('moves appointments handed to cashier out of the active Doctor queue', () => {
    expect(isDoctorActiveAppointment(appointment('READY_FOR_CHECKOUT'))).toBe(false)
    expect(isDoctorReadOnlyAppointment(appointment('READY_FOR_CHECKOUT'))).toBe(true)
  })

  it('keeps clinically completed appointments read-only without mixing cancelled outcomes into Doctor completion', () => {
    expect(isDoctorReadOnlyAppointment(appointment('COMPLETED'))).toBe(true)
    expect(isDoctorReadOnlyAppointment(appointment('NOT_STARTED', 'CANCELLED'))).toBe(false)
    expect(isDoctorReadOnlyAppointment(appointment('NOT_STARTED', 'NO_SHOW'))).toBe(false)
    expect(isDoctorReadOnlyAppointment(appointment('ARRIVED', 'LEFT_BEFORE_SEEN'))).toBe(false)
  })
})
