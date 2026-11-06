import type { Appointment } from '../../journey/api/journeyApi'

export function isDoctorActiveAppointment(appointment: Appointment) {
  return !appointment.outcome
    && !['READY_FOR_CHECKOUT', 'COMPLETED'].includes(appointment.journeyState)
}

export function isDoctorReadOnlyAppointment(appointment: Appointment) {
  return Boolean(appointment.outcome)
    || ['READY_FOR_CHECKOUT', 'COMPLETED'].includes(appointment.journeyState)
}
