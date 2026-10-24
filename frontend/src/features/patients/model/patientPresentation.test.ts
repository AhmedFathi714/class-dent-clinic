import { describe, expect, it } from 'vitest'
import { DUPLICATE_REASON_LABELS, FIELD_LABELS, HISTORY_LABELS, STATUS_LABELS } from './patientPresentation'

describe('patient Arabic presentation contract', () => {
  it('maps statuses, duplicate reasons and audit events to Arabic copy', () => {
    expect(STATUS_LABELS.ACTIVE).toBe('نشط')
    expect(STATUS_LABELS.INACTIVE).toBe('غير نشط')
    expect(DUPLICATE_REASON_LABELS.SAME_PHONE).toBe('نفس رقم الهاتف')
    expect(HISTORY_LABELS.PATIENT_UPDATED).toBe('تم تعديل بيانات المريض')
    expect(FIELD_LABELS.phone).toBe('رقم الهاتف')
  })

  it('does not use raw event codes as user-facing labels', () => {
    expect(Object.values(HISTORY_LABELS)).not.toContain('PATIENT_CREATED')
    expect(Object.values(HISTORY_LABELS)).not.toContain('PATIENT_UPDATED')
  })
})
