import { describe, expect, it } from 'vitest'
import { doctorLoads, getFinancialStatus, receptionTodaySummary, todayAppointments } from './mockTodayWorkspace'

describe('reception today workspace mock data', () => {
  it('provides the approved live clinic overview counts', () => {
    expect(receptionTodaySummary.inClinicCount).toBe(8)
    expect(receptionTodaySummary.readyForCheckoutCount).toBe(2)
    expect(receptionTodaySummary.cancelledCount).toBe(1)
  })

  it('keeps operational counts within total appointments', () => {
    expect(receptionTodaySummary.inClinicCount + receptionTodaySummary.completedCount + receptionTodaySummary.cancelledCount + receptionTodaySummary.noShowCount)
      .toBeLessThanOrEqual(receptionTodaySummary.appointmentCount)
  })

  it('uses unique appointment and patient file identifiers', () => {
    expect(new Set(todayAppointments.map((item) => item.id)).size).toBe(todayAppointments.length)
    expect(new Set(todayAppointments.map((item) => item.fileNumber)).size).toBe(todayAppointments.length)
  })

  it('does not contain negative financial values', () => {
    for (const appointment of todayAppointments) {
      expect(appointment.financial.totalDue).toBeGreaterThanOrEqual(0)
      expect(appointment.financial.totalPaid).toBeGreaterThanOrEqual(0)
      expect(appointment.financial.remaining).toBeGreaterThanOrEqual(0)
      expect(appointment.financial.remaining).toBeLessThanOrEqual(appointment.financial.totalDue)
    }
  })

  it('derives all four financial states used by reception', () => {
    expect(getFinancialStatus({ totalDue: 0, totalPaid: 0, remaining: 0, dueToday: 0, previousBalance: 0, lastPayment: null })).toBe('NO_AMOUNT_DUE')
    expect(getFinancialStatus({ totalDue: 600, totalPaid: 600, remaining: 0, dueToday: 600, previousBalance: 0, lastPayment: null })).toBe('PAID')
    expect(getFinancialStatus({ totalDue: 600, totalPaid: 200, remaining: 400, dueToday: 600, previousBalance: 0, lastPayment: null })).toBe('PARTIAL')
    expect(getFinancialStatus({ totalDue: 600, totalPaid: 0, remaining: 600, dueToday: 600, previousBalance: 0, lastPayment: null })).toBe('UNPAID')
  })

  it('includes reception-only patient context for every row', () => {
    for (const appointment of todayAppointments) {
      expect(appointment.phone).toBeTruthy()
      expect(appointment.recentActivity.lastAdminNote).toBeTruthy()
    }
  })

  it('includes a ready-for-checkout patient with a payable total', () => {
    const checkout = todayAppointments.find((appointment) => appointment.status === 'READY_FOR_CHECKOUT')
    expect(checkout).toBeDefined()
    expect((checkout?.financial.dueToday ?? 0) + (checkout?.financial.previousBalance ?? 0)).toBeGreaterThan(0)
  })

  it('provides operational load for every doctor', () => {
    expect(doctorLoads).toHaveLength(3)
    expect(doctorLoads.every((doctor) => doctor.total >= doctor.completed + doctor.waiting)).toBe(true)
  })
})
