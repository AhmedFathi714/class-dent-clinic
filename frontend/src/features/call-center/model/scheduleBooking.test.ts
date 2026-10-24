import { describe, expect, it } from 'vitest'
import { bookingStateForSlot, futureBookableStarts, hasCompleteScheduleSlot } from './scheduleBooking'

describe('schedule slot booking context',()=>{
  it('keeps doctor, branch, date and start time for the booking workspace',()=>{
    expect(bookingStateForSlot({doctorId:'doctor-1',branchId:'branch-1',date:'2026-10-13',startTime:'13:30'})).toEqual({slot:{doctorId:'doctor-1',branchId:'branch-1',date:'2026-10-13',startTime:'13:30'}})
  })

  it('requires all slot coordinates before opening Call Center booking',()=>{
    expect(hasCompleteScheduleSlot()).toBe(false)
    expect(hasCompleteScheduleSlot({doctorId:'doctor-1',branchId:'branch-1',date:'2026-10-13'})).toBe(false)
    expect(hasCompleteScheduleSlot({doctorId:'doctor-1',branchId:'branch-1',date:'2026-10-13',startTime:'13:30'})).toBe(true)
  })

  it('does not present elapsed starts as bookable actions',()=>{
    expect(futureBookableStarts(['2026-10-13T10:00:00.000Z','2026-10-13T12:00:00.000Z'],new Date('2026-10-13T11:00:00.000Z'))).toEqual(['2026-10-13T12:00:00.000Z'])
  })
})
