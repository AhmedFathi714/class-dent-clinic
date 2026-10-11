import { describe, expect, it } from 'vitest'
import { cashMovements, dailyClosing, expenses, patientPayments, receptionPatients } from './mockReceptionWorkspaces'

describe('reception workspaces mock data', () => {
  it('keeps patient-facing financial records linked to business file numbers', () => {
    expect(patientPayments.every((payment) => payment.fileNumber.startsWith('CD-'))).toBe(true)
    expect(receptionPatients.every((patient) => patient.fileNumber.startsWith('CD-'))).toBe(true)
  })

  it('separates payments, expenses and non-revenue cash movements', () => {
    expect(patientPayments.length).toBeGreaterThan(0)
    expect(expenses.length).toBeGreaterThan(0)
    expect(cashMovements.some((movement) => movement.direction === 'IN')).toBe(true)
    expect(cashMovements.some((movement) => movement.direction === 'OUT')).toBe(true)
  })

  it('calculates the expected closing cash from cash-only inputs', () => {
    const expected = dailyClosing.openingCash
      + dailyClosing.cashPatientPayments
      + dailyClosing.cashInMovements
      - dailyClosing.cashExpenses
      - dailyClosing.cashOutMovements

    expect(expected).toBe(12_450)
  })
})
