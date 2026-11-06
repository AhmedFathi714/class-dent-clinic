export type SupplierPaymentMethod = 'CASH' | 'CARD' | 'INSTAPAY' | 'BANK_TRANSFER' | 'ELECTRONIC_WALLET'

export interface SupplierPaymentCorrectionFields {
  supplierId: string
  branchId: string
  amount: string
  method: SupplierPaymentMethod
  paymentDate: string
  externalReference: string | null
}

export function createSupplierPaymentCorrectionDraft(payment: SupplierPaymentCorrectionFields): SupplierPaymentCorrectionFields {
  return { ...payment }
}

function moneyInMinorUnits(value: string) {
  const match = value.trim().match(/^(\d+)(?:\.(\d{1,2}))?$/)
  if (!match) return null
  return BigInt(match[1]) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'))
}

export function supplierPaymentAmountsEqual(left: string, right: string) {
  const leftAmount = moneyInMinorUnits(left)
  const rightAmount = moneyInMinorUnits(right)
  return leftAmount !== null && rightAmount !== null && leftAmount === rightAmount
}

function normalizeEvidence(value: string | null) {
  return (value ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
}

export function hasMaterialSupplierPaymentCorrection(original: SupplierPaymentCorrectionFields, replacement: SupplierPaymentCorrectionFields) {
  const originalAmount = moneyInMinorUnits(original.amount)
  const replacementAmount = moneyInMinorUnits(replacement.amount)
  return original.supplierId !== replacement.supplierId
    || original.branchId !== replacement.branchId
    || originalAmount === null
    || replacementAmount === null
    || originalAmount !== replacementAmount
    || original.method !== replacement.method
    || original.paymentDate !== replacement.paymentDate
    || normalizeEvidence(original.externalReference) !== normalizeEvidence(replacement.externalReference)
}

export interface PendingSupplierPayment {
  createdAt: string
  command: {
    branchId: string
    amount: string
    method: SupplierPaymentMethod
    paymentDate: string
    externalReference: string
    duplicateRiskAcknowledged: boolean
    allocations: Array<{ invoiceId: string; amount: string }>
    idempotencyKey: string
  }
}

export type SupplierActionKind = 'SUPPLIER_ALLOCATION' | 'SUPPLIER_ALLOCATION_REVERSAL' | 'SUPPLIER_PAYMENT_CORRECTION' | 'SUPPLIER_REFUND'

export interface PendingSupplierAction {
  createdAt: string
  kind: SupplierActionKind
  paymentId: string
  allocationId: string | null
  command: Record<string, unknown> & { idempotencyKey: string }
}
