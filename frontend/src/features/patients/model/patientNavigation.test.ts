import { describe, expect, it } from 'vitest'
import { patientReturnPath } from './patientNavigation'

describe('patientReturnPath', () => {
  it('returns doctors to their workspace and rejects unsafe patient-directory routes', () => {
    expect(patientReturnPath('/doctor', ['DOCTOR'])).toBe('/doctor')
    expect(patientReturnPath('/patients', ['DOCTOR'])).toBe('/doctor')
  })

  it('keeps role-safe reception and call-center sources', () => {
    expect(patientReturnPath('/reception/today?date=today', ['RECEPTION'])).toBe('/reception/today?date=today')
    expect(patientReturnPath('/call-center/confirmations', ['CALL_CENTER'])).toBe('/call-center/confirmations')
  })

  it('rejects external-looking and unrelated destinations', () => {
    expect(patientReturnPath('//example.invalid', ['OWNER'])).toBe('/patients')
    expect(patientReturnPath('/settings', ['RECEPTION'])).toBe('/reception/today')
  })
})
