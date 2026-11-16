import { describe, expect, it } from 'vitest'
import { doctorAvailabilityConflictMessage } from './doctorAvailabilityConflict'

describe('doctorAvailabilityConflictMessage', () => {
  it('presents a privacy-safe actionable appointment conflict', () => {
    expect(doctorAvailabilityConflictMessage({ code: 'SCHEDULE_HAS_FUTURE_APPOINTMENTS', details: { affectedCount: 2, affectedIntervals: [{ patientName: 'must not be rendered' }] } }))
      .toBe('لا يمكن تنفيذ الإجراء لأن للطبيب 2 مواعيد مستقبلية ستتأثر. لم يتم تغيير أو إلغاء أي موعد. راجع مواعيد الطبيب، عالج التعارض من مسار المواعيد المصرح، ثم أعد المحاولة.')
  })

  it('does not replace unrelated errors', () => {
    expect(doctorAvailabilityConflictMessage({ code: 'AUTH_FORBIDDEN' })).toBeNull()
    expect(doctorAvailabilityConflictMessage(null)).toBeNull()
  })
})
