import { describe, expect, it } from 'vitest'
import { moneyToCents } from '../../../shared/money'
import { addAnchoredMonths, calculateAgreementSchedule } from './agreement-schedule'

describe('orthodontic agreement schedule', () => {
  const validFixedTerms = {
    pricingMethod: 'FIXED_MONTHLY' as const,
    paymentMode: 'DOWN_PAYMENT_INSTALLMENTS',
    dueBasis: 'QUALIFYING_ATTENDANCE',
    agreedTotal: '11700.00',
    downPaymentAmount: '900.00',
    downPaymentDueDate: '2026-10-17',
    monthlyInstallmentCount: 12,
    monthlyInstallmentAmount: '900.00',
    finalPaymentAmount: '0.00',
    finalDueType: 'NONE',
  }

  it.each(['agreedTotal', 'downPaymentAmount', 'monthlyInstallmentAmount', 'finalPaymentAmount'] as const)(
    'rejects every non-scalar or malformed %s input before schedule calculation',
    (field) => {
      const invalidValues: unknown[] = [
        undefined, null, '', ' ', false, true, [900], [900, 100], {}, { amount: '900.00' },
        'not-money', '900.001', Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY,
        Number.MAX_SAFE_INTEGER,
      ]
      for (const value of invalidValues) {
        expect(() => calculateAgreementSchedule({ ...validFixedTerms, [field]: value })).toThrowError(
          expect.objectContaining({ field }),
        )
      }
    },
  )

  it('accepts explicit supported number scalars and reconciles them exactly', () => {
    const result = calculateAgreementSchedule({
      ...validFixedTerms,
      agreedTotal: 11700,
      downPaymentAmount: 900,
      monthlyInstallmentAmount: 900,
      finalPaymentAmount: 0,
    })
    expect(result).toMatchObject({
      agreedTotal: '11700.00',
      downPaymentAmount: '900.00',
      monthlyInstallmentAmount: '900.00',
      finalPaymentAmount: '0.00',
    })
    expect(result.rows.reduce((sum, row) => sum + moneyToCents(row.amount), 0n)).toBe(1170000n)
  })

  it('accepts the exact numeric(12,2) maximum and rejects one cent beyond storage precision', () => {
    expect(calculateAgreementSchedule({
      pricingMethod: 'AGREED_TOTAL',
      paymentMode: 'FULL_PAYMENT',
      agreedTotal: '9999999999.99',
      downPaymentDueDate: '2026-10-17',
    }).agreedTotal).toBe('9999999999.99')

    expect(() => calculateAgreementSchedule({
      ...validFixedTerms,
      agreedTotal: '10000000000.00',
      downPaymentAmount: '0.00',
      monthlyInstallmentCount: 1,
      monthlyInstallmentAmount: '10000000000.00',
      finalPaymentAmount: '0.00',
    })).toThrowError(expect.objectContaining({ field: 'agreedTotal' }))
  })

  it('rejects negative agreement inputs, including values beyond the signed storage bound', () => {
    for (const agreedTotal of ['-1.00', '-9999999999.99', '-10000000000.00']) {
      expect(() => calculateAgreementSchedule({
        pricingMethod: 'AGREED_TOTAL',
        paymentMode: 'FULL_PAYMENT',
        agreedTotal,
        downPaymentDueDate: '2026-10-17',
      })).toThrowError(expect.objectContaining({ field: 'agreedTotal' }))
    }
  })

  it('accepts explicit zero only where the fixed schedule contract permits it', () => {
    const result = calculateAgreementSchedule({
      ...validFixedTerms,
      agreedTotal: '10800.00',
      downPaymentAmount: 0,
      finalPaymentAmount: 0,
    })
    expect(result.downPaymentAmount).toBe('0.00')
    expect(result.finalPaymentAmount).toBe('0.00')
    expect(result.rows).toHaveLength(12)
  })

  it('rejects incomplete fixed-installment pricing instead of deriving a patient agreement total', () => {
    expect(() => calculateAgreementSchedule({
      pricingMethod: 'FIXED_MONTHLY',
      paymentMode: 'DOWN_PAYMENT_INSTALLMENTS',
      dueBasis: 'QUALIFYING_ATTENDANCE',
      downPaymentAmount: '900',
      downPaymentDueDate: '2026-10-17',
      monthlyInstallmentCount: 12,
      monthlyInstallmentAmount: '900',
      finalPaymentAmount: '0',
      finalDueType: 'NONE',
    })).toThrowError(expect.objectContaining({ field: 'agreedTotal' }))
  })

  it('rejects a fixed-installment schedule that does not equal the explicitly agreed total', () => {
    expect(() => calculateAgreementSchedule({
      pricingMethod: 'FIXED_MONTHLY',
      paymentMode: 'DOWN_PAYMENT_INSTALLMENTS',
      dueBasis: 'QUALIFYING_ATTENDANCE',
      agreedTotal: '12000',
      downPaymentAmount: '900',
      downPaymentDueDate: '2026-10-17',
      monthlyInstallmentCount: 12,
      monthlyInstallmentAmount: '900',
      finalPaymentAmount: '0',
      finalDueType: 'NONE',
    })).toThrowError(expect.objectContaining({ field: 'agreedTotal' }))
  })

  it('requires an explicit zero down payment instead of interpreting an omitted amount as zero', () => {
    expect(() => calculateAgreementSchedule({
      pricingMethod: 'FIXED_MONTHLY',
      paymentMode: 'DOWN_PAYMENT_INSTALLMENTS',
      dueBasis: 'QUALIFYING_ATTENDANCE',
      agreedTotal: '10800',
      monthlyInstallmentCount: 12,
      monthlyInstallmentAmount: '900',
      finalPaymentAmount: '0',
      finalDueType: 'NONE',
    })).toThrowError(expect.objectContaining({ field: 'downPaymentAmount' }))
  })

  it.each([undefined, null, '', ' ', false, true, [], [1], [1, 2], {}, '1.5', '1e1', Number.NaN, Number.POSITIVE_INFINITY])('rejects non-explicit installment count input %j', (monthlyInstallmentCount) => {
    expect(() => calculateAgreementSchedule({
      pricingMethod: 'AGREED_TOTAL',
      paymentMode: 'DOWN_PAYMENT_INSTALLMENTS',
      dueBasis: 'QUALIFYING_ATTENDANCE',
      agreedTotal: '750',
      downPaymentAmount: '750',
      downPaymentDueDate: '2026-10-17',
      monthlyInstallmentCount,
      finalPaymentAmount: '0',
      finalDueType: 'NONE',
    })).toThrowError(expect.objectContaining({ field: 'monthlyInstallmentCount' }))
  })

  it('accepts explicit numeric and string zero installment counts for a fully upfront schedule', () => {
    for (const monthlyInstallmentCount of [0, '0']) {
      expect(calculateAgreementSchedule({
        pricingMethod: 'AGREED_TOTAL',
        paymentMode: 'DOWN_PAYMENT_INSTALLMENTS',
        dueBasis: 'QUALIFYING_ATTENDANCE',
        agreedTotal: '750',
        downPaymentAmount: '750',
        downPaymentDueDate: '2026-10-17',
        monthlyInstallmentCount,
        finalPaymentAmount: '0',
        finalDueType: 'NONE',
      }).monthlyInstallmentCount).toBe(0)
    }
  })

  it('creates the 900 + twelve qualifying-attendance installments proposal as a finite 11700 agreement', () => {
    const result = calculateAgreementSchedule({ pricingMethod: 'FIXED_MONTHLY', paymentMode: 'DOWN_PAYMENT_INSTALLMENTS', dueBasis: 'QUALIFYING_ATTENDANCE', agreedTotal: '11700', downPaymentAmount: '900', downPaymentDueDate: '2026-10-17', monthlyInstallmentCount: 12, monthlyInstallmentAmount: '900', finalPaymentAmount: '0', finalDueType: 'NONE' })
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
    const result = calculateAgreementSchedule({ pricingMethod: 'FIXED_MONTHLY', paymentMode: 'DOWN_PAYMENT_INSTALLMENTS', dueBasis: 'CALENDAR_DATE', agreedTotal: '2700', downPaymentAmount: '900', downPaymentDueDate: '2026-10-17', firstInstallmentDate: '2026-11-17', monthlyInstallmentCount: 2, monthlyInstallmentAmount: '900', finalPaymentAmount: '0', finalDueType: 'NONE' })
    expect(result.rows.slice(1).map((row) => row.dueDate)).toEqual(['2026-11-17', '2026-12-17'])
  })

  it('calculates fixed down payment plus fixed installments exactly', () => {
    const result = calculateAgreementSchedule({ pricingMethod: 'FIXED_MONTHLY', paymentMode: 'DOWN_PAYMENT_INSTALLMENTS', dueBasis: 'CALENDAR_DATE', agreedTotal: '17000', downPaymentAmount: '5000', downPaymentDueDate: '2026-10-15', firstInstallmentDate: '2026-11-15', monthlyInstallmentCount: 12, monthlyInstallmentAmount: '1000', finalPaymentAmount: '0', finalDueType: 'NONE' })
    expect(result.agreedTotal).toBe('17000.00')
    expect(result.rows.reduce((sum, row) => sum + Number(row.amount), 0)).toBe(17000)
  })

  it('calculates 30 percent as 4500 and twelve 875 installments', () => {
    const result = calculateAgreementSchedule({ pricingMethod: 'AGREED_TOTAL', paymentMode: 'DOWN_PAYMENT_INSTALLMENTS', dueBasis: 'CALENDAR_DATE', agreedTotal: '15000', downPaymentPercentage: '30', downPaymentDueDate: '2026-10-15', firstInstallmentDate: '2026-11-15', monthlyInstallmentCount: 12, finalPaymentAmount: '0', finalDueType: 'NONE' })
    expect(result.downPaymentAmount).toBe('4500.00')
    expect(result.rows.filter((row) => row.type === 'MONTHLY_INSTALLMENT').every((row) => row.amount === '875.00')).toBe(true)
  })

  it('puts indivisible cents into the final monthly installment', () => {
    const result = calculateAgreementSchedule({ pricingMethod: 'AGREED_TOTAL', paymentMode: 'DOWN_PAYMENT_INSTALLMENTS', dueBasis: 'CALENDAR_DATE', agreedTotal: '100.00', downPaymentAmount: '0', firstInstallmentDate: '2026-01-31', monthlyInstallmentCount: 3, finalPaymentAmount: '0', finalDueType: 'NONE' })
    expect(result.rows.map((row) => row.amount)).toEqual(['33.33', '33.33', '33.34'])
  })

  it('preserves the original monthly anchor through February and leap years', () => {
    expect(addAnchoredMonths('2027-01-31', 1)).toBe('2027-02-28')
    expect(addAnchoredMonths('2027-01-31', 2)).toBe('2027-03-31')
    expect(addAnchoredMonths('2028-01-31', 1)).toBe('2028-02-29')
    expect(addAnchoredMonths('2026-01-30', 2)).toBe('2026-03-30')
  })

  it('rejects milestone billing until an authorized case milestone exists', () => {
    expect(() => calculateAgreementSchedule({ pricingMethod: 'AGREED_TOTAL', paymentMode: 'DOWN_PAYMENT_INSTALLMENTS', dueBasis: 'QUALIFYING_ATTENDANCE', agreedTotal: '1000', downPaymentAmount: '900', monthlyInstallmentCount: 0, finalPaymentAmount: '100', finalDueType: 'MILESTONE', finalMilestoneCode: 'RETAINER_DELIVERED' })).toThrow(/Milestone/)
  })

  it('keeps a fixed-date final payment inside the agreed total exactly once', () => {
    const result = calculateAgreementSchedule({ pricingMethod: 'AGREED_TOTAL', paymentMode: 'DOWN_PAYMENT_INSTALLMENTS', dueBasis: 'CALENDAR_DATE', agreedTotal: '1000.00', downPaymentAmount: '200.00', downPaymentDueDate: '2026-01-01', firstInstallmentDate: '2026-02-01', monthlyInstallmentCount: 3, finalPaymentAmount: '100.00', finalDueType: 'FIXED_DATE', finalDueDate: '2026-05-01' })
    expect(result.rows.map((row) => row.amount)).toEqual(['200.00', '233.33', '233.33', '233.34', '100.00'])
    expect(result.rows.at(-1)).toMatchObject({ type: 'FINAL_PAYMENT', dueType: 'DATE', dueDate: '2026-05-01' })
    expect(result.rows.reduce((sum, row) => sum + moneyToCents(row.amount), 0n)).toBe(100000n)
  })

  it('supports an explicit full-upfront agreement without dividing by zero', () => {
    const result = calculateAgreementSchedule({ pricingMethod: 'AGREED_TOTAL', paymentMode: 'DOWN_PAYMENT_INSTALLMENTS', dueBasis: 'QUALIFYING_ATTENDANCE', agreedTotal: '750.00', downPaymentAmount: '750.00', downPaymentDueDate: '2026-01-01', monthlyInstallmentCount: 0, finalPaymentAmount: '0', finalDueType: 'NONE' })
    expect(result.rows).toEqual([{ type: 'DOWN_PAYMENT', sequence: 1, label: 'الدفعة المقدمة', amount: '750.00', dueType: 'DATE', dueDate: '2026-01-01', milestoneCode: null }])
  })
})
