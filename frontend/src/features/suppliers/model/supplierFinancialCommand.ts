export type SupplierPaymentMethod = 'CASH' | 'CARD' | 'INSTAPAY' | 'BANK_TRANSFER' | 'ELECTRONIC_WALLET'

export interface SupplierPaymentScope {
  userId: string
  clinicId: string
  supplierId: string
  branchId: string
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

const PREFIX = 'classdent:pending-supplier-payment:'
const ACTION_PREFIX = 'classdent:pending-supplier-action:'

export function pendingSupplierPaymentKey(scope: SupplierPaymentScope) {
  return `${PREFIX}${scope.userId}:${scope.clinicId}:${scope.supplierId}:${scope.branchId}`
}

export function savePendingSupplierPayment(storage: Storage, scope: SupplierPaymentScope, pending: PendingSupplierPayment) {
  storage.setItem(pendingSupplierPaymentKey(scope), JSON.stringify(pending))
}

export function loadPendingSupplierPayment(storage: Storage, scope: SupplierPaymentScope): PendingSupplierPayment | null {
  const raw = storage.getItem(pendingSupplierPaymentKey(scope))
  if (!raw) return null
  try {
    const pending = JSON.parse(raw) as PendingSupplierPayment
    if (
      !pending?.createdAt ||
      !pending.command ||
      pending.command.branchId !== scope.branchId ||
      typeof pending.command.idempotencyKey !== 'string' ||
      pending.command.idempotencyKey.length < 8 ||
      typeof pending.command.amount !== 'string' ||
      typeof pending.command.externalReference !== 'string' ||
      !pending.command.externalReference.trim() ||
      typeof pending.command.duplicateRiskAcknowledged !== 'boolean' ||
      !Array.isArray(pending.command.allocations)
    ) return null
    return pending
  } catch {
    return null
  }
}

export function removePendingSupplierPayment(storage: Storage, scope: SupplierPaymentScope) {
  storage.removeItem(pendingSupplierPaymentKey(scope))
}

export function pendingSupplierActionKey(scope: SupplierPaymentScope, kind: SupplierActionKind, paymentId: string, allocationId?: string | null) {
  return `${ACTION_PREFIX}${scope.userId}:${scope.clinicId}:${scope.supplierId}:${scope.branchId}:${paymentId}:${kind}:${allocationId ?? '-'}`
}

export function savePendingSupplierAction(storage: Storage, scope: SupplierPaymentScope, pending: PendingSupplierAction) {
  storage.setItem(pendingSupplierActionKey(scope, pending.kind, pending.paymentId, pending.allocationId), JSON.stringify(pending))
}

export function loadPendingSupplierAction(storage: Storage, scope: SupplierPaymentScope, kind: SupplierActionKind, paymentId: string, allocationId?: string | null): PendingSupplierAction | null {
  const raw = storage.getItem(pendingSupplierActionKey(scope, kind, paymentId, allocationId))
  if (!raw) return null
  try {
    const pending = JSON.parse(raw) as PendingSupplierAction
    if (
      !pending?.createdAt ||
      pending.kind !== kind ||
      pending.paymentId !== paymentId ||
      pending.allocationId !== (allocationId ?? null) ||
      !pending.command ||
      typeof pending.command.idempotencyKey !== 'string' ||
      pending.command.idempotencyKey.length < 8
    ) return null
    return pending
  } catch {
    return null
  }
}

export function removePendingSupplierAction(storage: Storage, scope: SupplierPaymentScope, pending: Pick<PendingSupplierAction, 'kind' | 'paymentId' | 'allocationId'>) {
  storage.removeItem(pendingSupplierActionKey(scope, pending.kind, pending.paymentId, pending.allocationId))
}
