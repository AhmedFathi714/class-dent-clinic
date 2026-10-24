import { describe, expect, it } from 'vitest'
import { moneyToCents } from '../../../shared/money'
import { addAnchoredMonths, calculateAgreementSchedule } from './agreement-schedule'

describe('orthodontic agreement schedule', () => {
  it('creates the 900 + twelve qualifying-attendance installments proposal as a finite 11700 agreement', () => {
    const result = calculateAgreementSchedule({ pricingMethod: 'FIXED_MONTHLY', paymentMode: 'DOWN_PAYMENT_INSTALLMENTS', dueBasis: 'QUALIFYING_ATTENDANCE', downPaymentAmount: '900', downPaymentDueDate: '2026-10-17', monthlyInstallmentCount: 12, monthlyInstallmentAmount: '900' })
    expect(result.agreedTotal).toBe('11700.00')
    expect(result.rows[0]).toMatchObject({ type: 'DOWN_PAYMENT', amount: '900.00', dueType: 'DATE' })
    expect(result.rows.slice(1)).toHaveLength(12)
    expect(result.rows.slice(1).every((row) => row.amount === '900.00' && row.dueType === 'ATTENDANCE' && row.dueDate === null)).toBe(true)
  })

  it('creates one obligation for full payment and no later installments', () => {
    const result = calculateAgreementSchedule({ pricingMethod: 'AGREED_TOTAL', paymentMode: 'FULL_PAYMENT', agreedTotal: '11700', downPaymentDueDate: '2026-10-17' })
    expect(result).toMatchObject({ paymentMode: 'FULL_PAYMENT', agreedTotal: '11700.00', monthlyInstallmentCount: 0 })
    expect(result.rows).toEqual([{ type: 'DOWN_PAYMENT', sequence: 1, label: 'المبلغ الكامل المتفق عليه', amount: '11700.00', dueType: 'DATE', dueDate: '2026-10-17', milestoneCode: null }])
  })

  it('preserves explicit calendar scheduling for legacy agreement versions', () => {
    const result = calculateAgreementSchedule({ pricingMethod: 'FIXED_MONTHLY', dueBasis: 'CALENDAR_DATE', downPaymentAmount: '900', downPaymentDueDate: '2026-10-17', firstInstallmentDate: '2026-11-17', monthlyInstallmentCount: 2, monthlyInstallmentAmount: '900' })
    expect(result.rows.slice(1).map((row) => row.dueDate)).toEqual(['2026-11-17', '2026-12-17'])
  })

  it('calculates fixed down payment plus fixed installments exactly', () => {
    const result = calculateAgreementSchedule({ pricingMethod: 'FIXED_MONTHLY', downPaymentAmount: '5000', downPaymentDueDate: '2026-10-15', firstInstallmentDate: '2026-11-15', monthlyInstallmentCount: 12, monthlyInstallmentAmount: '1000', finalPaymentAmount: '0' })
    expect(result.agreedTotal).toBe('17000.00')
    expect(result.rows.reduce((sum, row) => sum + Number(row.amount), 0)).toBe(17000)
  })

  it('calculates 30 percent as 4500 and twelve 875 installments', () => {
    const result = calculateAgreementSchedule({ pricingMethod: 'AGREED_TOTAL', agreedTotal: '15000', downPaymentPercentage: '30', downPaymentDueDate: '2026-10-15', firstInstallmentDate: '2026-11-15', monthlyInstallmentCount: 12, finalPaymentAmount: '0' })
    expect(result.downPaymentAmount).toBe('4500.00')
    expect(result.rows.filter((row) => row.type === 'MONTHLY_INSTALLMENT').every((row) => row.amount === '875.00')).toBe(true)
  })

  it('puts indivisible cents into the final monthly installment', () => {
    const result = calculateAgreementSchedule({ pricingMethod: 'AGREED_TOTAL', agreedTotal: '100.00', downPaymentAmount: '0', firstInstallmentDate: '2026-01-31', monthlyInstallmentCount: 3, finalPaymentAmount: '0' })
    expect(result.rows.map((row) => row.amount)).toEqual(['33.33', '33.33', '33.34'])
  })

  it('preserves the original monthly anchor through February and leap years', () => {
    expect(addAnchoredMonths('2027-01-31', 1)).toBe('2027-02-28')
    expect(addAnchoredMonths('2027-01-31', 2)).toBe('2027-03-31')
    expect(addAnchoredMonths('2028-01-31', 1)).toBe('2028-02-29')
    expect(addAnchoredMonths('2026-01-30', 2)).toBe('2026-03-30')
  })

  it('rejects milestone billing until an authorized case milestone exists', () => {
    expect(() => calculateAgreementSchedule({ pricingMethod: 'AGREED_TOTAL', agreedTotal: '1000', downPaymentAmount: '900', monthlyInstallmentCount: 0, finalPaymentAmount: '100', finalDueType: 'MILESTONE', finalMilestoneCode: 'RETAINER_DELIVERED' })).toThrow(/Milestone/)
  })

  it('keeps a fixed-date final payment inside the agreed total exactly once', () => {
    const result = calculateAgreementSchedule({ pricingMethod: 'AGREED_TOTAL', agreedTotal: '1000.00', downPaymentAmount: '200.00', downPaymentDueDate: '2026-01-01', firstInstallmentDate: '2026-02-01', monthlyInstallmentCount: 3, finalPaymentAmount: '100.00', finalDueType: 'FIXED_DATE', finalDueDate: '2026-05-01' })
    expect(result.rows.map((row) => row.amount)).toEqual(['200.00', '233.33', '233.33', '233.34', '100.00'])
    expect(result.rows.at(-1)).toMatchObject({ type: 'FINAL_PAYMENT', dueType: 'DATE', dueDate: '2026-05-01' })
    expect(result.rows.reduce((sum, row) => sum + moneyToCents(row.amount), 0n)).toBe(100000n)
  })

  it('supports an explicit full-upfront agreement without dividing by zero', () => {
    const result = calculateAgreementSchedule({ pricingMethod: 'AGREED_TOTAL', agreedTotal: '750.00', downPaymentAmount: '750.00', downPaymentDueDate: '2026-01-01', monthlyInstallmentCount: 0, finalPaymentAmount: '0' })
    expect(result.rows).toEqual([{ type: 'DOWN_PAYMENT', sequence: 1, label: 'الدفعة المقدمة', amount: '750.00', dueType: 'DATE', dueDate: '2026-01-01', milestoneCode: null }])
  })
})
