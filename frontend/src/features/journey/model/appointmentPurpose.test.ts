import { describe, expect, it } from 'vitest'
import { appointmentPurposeDurations } from './appointmentPurpose'

describe('appointment purpose durations', () => {
  it('uses the confirmed examination and follow-up durations', () => {
    expect(appointmentPurposeDurations).toEqual({
      DENTAL_EXAM: 30,
      ORTHODONTIC_EXAM: 30,
      GENERAL_FOLLOW_UP: 10,
      ORTHODONTIC_FOLLOW_UP: 15,
      PROSTHODONTIC_FOLLOW_UP: 10,
      IMPLANT_FOLLOW_UP: 10,
    })
  })
})
