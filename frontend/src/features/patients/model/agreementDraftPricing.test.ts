import { describe, expect, it } from 'vitest'
import { validateAgreementDraftPricing } from './agreementDraftPricing'

describe('orthodontic agreement draft pricing', () => {
  it('keeps a new installment agreement incomplete while all financial fields are blank', () => {
    expect(validateAgreementDraftPricing({
      paymentMode: 'DOWN_PAYMENT_INSTALLMENTS',
      total: '',
      down: '',
      downDate: '',
      count: '',
      monthly: '',
      finalAmount: '',
      finalDate: '',
    })).toMatchObject({ valid: false, field: 'total' })
  })

  it('accepts an explicitly entered zero down payment and exact installment total', () => {
    expect(validateAgreementDraftPricing({
      paymentMode: 'DOWN_PAYMENT_INSTALLMENTS',
      total: '10800.00',
      down: '0',
      downDate: '',
      count: '12',
      monthly: '900',
      finalAmount: '0',
      finalDate: '',
    })).toEqual({ valid: true })
  })

  it('rejects floating-point-looking or inconsistent schedule arithmetic', () => {
    expect(validateAgreementDraftPricing({
      paymentMode: 'DOWN_PAYMENT_INSTALLMENTS',
      total: '11700.01',
      down: '900',
      downDate: '2026-11-08',
      count: '12',
      monthly: '900',
      finalAmount: '0',
      finalDate: '',
    })).toMatchObject({ valid: false, field: 'total' })
    expect(validateAgreementDraftPricing({
      paymentMode: 'DOWN_PAYMENT_INSTALLMENTS',
      total: '1e4',
      down: '0',
      downDate: '',
      count: '10',
      monthly: '1000',
      finalAmount: '0',
      finalDate: '',
    })).toMatchObject({ valid: false, field: 'total' })
  })

  it('requires an explicit positive full-payment total and its due date', () => {
    expect(validateAgreementDraftPricing({ paymentMode: 'FULL_PAYMENT', total: '', down: '', downDate: '', count: '', monthly: '', finalAmount: '', finalDate: '' })).toMatchObject({ valid: false, field: 'total' })
    expect(validateAgreementDraftPricing({ paymentMode: 'FULL_PAYMENT', total: '25000', down: '', downDate: '2026-11-08', count: '', monthly: '', finalAmount: '', finalDate: '' })).toEqual({ valid: true })
  })
})
