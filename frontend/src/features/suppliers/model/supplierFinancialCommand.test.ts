import { describe, expect, it } from 'vitest'
import {
  createSupplierPaymentCorrectionDraft,
  hasMaterialSupplierPaymentCorrection,
  supplierPaymentAmountsEqual,
  loadPendingSupplierPayment,
  loadPendingSupplierAction,
  pendingSupplierPaymentKey,
  removePendingSupplierAction,
  removePendingSupplierPayment,
  savePendingSupplierAction,
  savePendingSupplierPayment,
  type PendingSupplierPayment,
  type SupplierPaymentScope,
  type PendingSupplierAction,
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

class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>()
  get length() { return this.values.size }
  clear() { this.values.clear() }
  getItem(key: string) { return this.values.get(key) ?? null }
  key(index: number) { return [...this.values.keys()][index] ?? null }
  removeItem(key: string) { this.values.delete(key) }
  setItem(key: string, value: string) { this.values.set(key, value) }
}

const scope: SupplierPaymentScope = {
  userId: 'user-1',
  clinicId: 'clinic-1',
  supplierId: 'supplier-1',
  branchId: 'branch-1',
}
const pending: PendingSupplierPayment = {
  createdAt: '2026-10-29T10:00:00.000Z',
  command: {
    branchId: 'branch-1',
    amount: '4000.00',
    method: 'CASH',
    paymentDate: '2026-10-29',
    externalReference: 'CASH-RECEIPT-1001',
    duplicateRiskAcknowledged: false,
    allocations: [{ invoiceId: 'invoice-1', amount: '3000.00' }],
    idempotencyKey: 'supplier-command-1',
  },
}

describe('supplier payment recovery storage', () => {
  it('restores only the exact user, clinic, supplier, and branch command', () => {
    const storage = new MemoryStorage()
    savePendingSupplierPayment(storage, scope, pending)
    expect(loadPendingSupplierPayment(storage, scope)).toEqual(pending)
    expect(loadPendingSupplierPayment(storage, { ...scope, supplierId: 'supplier-2' })).toBeNull()
  })

  it('keeps the original idempotency key until the outcome is verified', () => {
    const storage = new MemoryStorage()
    savePendingSupplierPayment(storage, scope, pending)
    expect(loadPendingSupplierPayment(storage, scope)?.command.idempotencyKey).toBe('supplier-command-1')
    removePendingSupplierPayment(storage, scope)
    expect(loadPendingSupplierPayment(storage, scope)).toBeNull()
  })

  it('fails closed for malformed or cross-branch stored data', () => {
    const storage = new MemoryStorage()
    storage.setItem(pendingSupplierPaymentKey(scope), JSON.stringify({ ...pending, command: { ...pending.command, branchId: 'branch-2' } }))
    expect(loadPendingSupplierPayment(storage, scope)).toBeNull()
    storage.setItem(pendingSupplierPaymentKey(scope), '{bad-json')
    expect(loadPendingSupplierPayment(storage, scope)).toBeNull()
    storage.setItem(pendingSupplierPaymentKey(scope), JSON.stringify({ ...pending, command: { ...pending.command, externalReference: '' } }))
    expect(loadPendingSupplierPayment(storage, scope)).toBeNull()
  })
})

describe('supplier follow-up financial action recovery storage', () => {
  const action: PendingSupplierAction = {
    createdAt: '2026-10-29T11:00:00.000Z',
    kind: 'SUPPLIER_REFUND',
    paymentId: 'payment-1',
    allocationId: null,
    command: { amount: '20.00', method: 'CASH', refundDate: '2026-10-29', idempotencyKey: 'refund-command-1' },
  }

  it('keeps the same durable identity for a supplier action until its outcome is known', () => {
    const storage = new MemoryStorage()
    savePendingSupplierAction(storage, scope, action)
    expect(loadPendingSupplierAction(storage, scope, action.kind, action.paymentId)?.command.idempotencyKey).toBe('refund-command-1')
    removePendingSupplierAction(storage, scope, action)
    expect(loadPendingSupplierAction(storage, scope, action.kind, action.paymentId)).toBeNull()
  })

  it('does not restore an action across payment or branch scope', () => {
    const storage = new MemoryStorage()
    savePendingSupplierAction(storage, scope, action)
    expect(loadPendingSupplierAction(storage, scope, action.kind, 'payment-2')).toBeNull()
    expect(loadPendingSupplierAction(storage, { ...scope, branchId: 'branch-2' }, action.kind, action.paymentId)).toBeNull()
  })
})
