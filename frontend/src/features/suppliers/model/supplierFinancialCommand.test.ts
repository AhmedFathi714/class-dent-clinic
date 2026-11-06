import { describe, expect, it } from 'vitest'
import {
  createSupplierPaymentCorrectionDraft,
  hasMaterialSupplierPaymentCorrection,
  supplierPaymentAmountsEqual,
} from './supplierFinancialCommand'

const originalPayment = {
  supplierId: 'supplier-1',
  branchId: 'branch-1',
  amount: '100.00',
  method: 'BANK_TRANSFER' as const,
  paymentDate: '2026-10-28',
  externalReference: 'BANK-REF-100',
}

describe('supplier payment correction draft', () => {
  it('preserves the original effective date instead of defaulting to today', () => {
    expect(createSupplierPaymentCorrectionDraft(originalPayment)).toEqual(originalPayment)
  })

  it('treats normalized money and evidence as a canonical no-op', () => {
    expect(hasMaterialSupplierPaymentCorrection(originalPayment, {
      ...originalPayment,
      amount: '100',
      externalReference: '  bank-ref-100  ',
    })).toBe(false)
  })

  it('recognizes intentional supplier, date, amount, method, branch, or evidence changes', () => {
    expect(hasMaterialSupplierPaymentCorrection(originalPayment, { ...originalPayment, paymentDate: '2026-10-29' })).toBe(true)
    expect(hasMaterialSupplierPaymentCorrection(originalPayment, { ...originalPayment, supplierId: 'supplier-2' })).toBe(true)
  })

  it('compares duplicate-risk amounts canonically in minor units', () => {
    expect(supplierPaymentAmountsEqual('120.00', '120')).toBe(true)
    expect(supplierPaymentAmountsEqual('120.00', '120.01')).toBe(false)
  })
})
