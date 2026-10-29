import type { PendingSupplierPayment, SupplierActionKind, SupplierPaymentMethod } from '../model/supplierFinancialCommand'

export interface Supplier {
  id: string
  name: string
  phone: string | null
  contactName: string | null
  notes: string | null
  status: 'ACTIVE' | 'INACTIVE'
  invoiced: string
  paid: string
  allocated: string
  refunded: string
  unallocated: string
  outstanding: string
  balance: string
  legacyInvoiced: string
  legacyPaid: string
  hasLegacyUnreconciled: boolean
}

export interface SupplierInvoice {
  id: string
  branchId: string | null
  invoiceNumber: string
  internalReference: string | null
  invoiceDate: string
  amount: string
  allocatedAmount: string
  outstandingAmount: string
  recordOrigin: 'ERP_V1' | 'LEGACY_UNRECONCILED'
}

export interface SupplierPayment {
  id: string
  supplierId: string
  branchId: string | null
  amount: string
  allocatedAmount: string
  refundedAmount: string
  unallocatedAmount: string
  method: SupplierPaymentMethod
  paymentDate: string | null
  businessDate: string | null
  referenceNumber: string | null
  externalReference: string | null
  recordOrigin: 'ERP_V1' | 'LEGACY_UNRECONCILED'
  occurredAt: string
  reversed: boolean
  duplicateRisk: boolean
  allocations: Array<{ id: string; invoiceId: string; invoiceNumber: string; amount: string }>
}

export interface SupplierLedger {
  invoices: SupplierInvoice[]
  payments: SupplierPayment[]
}

interface Envelope<T> { success: boolean; data: T }
interface ErrorEnvelope { error?: { code?: string; message?: string } }

export class SupplierApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message)
  }
}

async function request<T>(token: string, path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/suppliers${path}`, {
    ...init,
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...init?.headers },
  })
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as ErrorEnvelope
    throw new SupplierApiError(body.error?.message ?? 'تعذر تنفيذ العملية', response.status, body.error?.code)
  }
  return ((await response.json()) as Envelope<T>).data
}

export const supplierApi = {
  list: (token: string) => request<Supplier[]>(token, ''),
  create: (token: string, input: Record<string, unknown>) => request<Supplier>(token, '', { method: 'POST', body: JSON.stringify(input) }),
  ledger: (token: string, id: string) => request<SupplierLedger>(token, `/${id}/ledger`),
  invoice: (token: string, id: string, input: Record<string, unknown>) => request<SupplierInvoice>(token, `/${id}/invoices`, { method: 'POST', body: JSON.stringify(input) }),
  payment: (token: string, id: string, input: PendingSupplierPayment['command']) => request<SupplierPayment>(token, `/${id}/payments`, { method: 'POST', body: JSON.stringify(input) }),
  verifyPayment: (token: string, id: string, idempotencyKey: string) => request<{ status: 'COMMITTED' | 'NOT_FOUND'; payment: SupplierPayment | null }>(token, `/${id}/payment-commands/${encodeURIComponent(idempotencyKey)}`),
  verifyCommand: (token: string, id: string, operationType: SupplierActionKind, idempotencyKey: string) => request<{ status: 'COMMITTED' | 'NOT_FOUND' }>(token, `/${id}/commands/${operationType}/${encodeURIComponent(idempotencyKey)}`),
  allocatePayment: (token: string, supplierId: string, paymentId: string, input: Record<string, unknown>) => request<SupplierPayment>(token, `/${supplierId}/payments/${paymentId}/allocations`, { method: 'POST', body: JSON.stringify(input) }),
  reverseAllocation: (token: string, supplierId: string, paymentId: string, allocationId: string, input: Record<string, unknown>) => request<SupplierPayment>(token, `/${supplierId}/payments/${paymentId}/allocations/${allocationId}/reverse`, { method: 'POST', body: JSON.stringify(input) }),
  correctPayment: (token: string, supplierId: string, paymentId: string, input: Record<string, unknown>) => request<SupplierPayment>(token, `/${supplierId}/payments/${paymentId}/corrections`, { method: 'POST', body: JSON.stringify(input) }),
  refundPayment: (token: string, supplierId: string, paymentId: string, input: Record<string, unknown>) => request(token, `/${supplierId}/payments/${paymentId}/refunds`, { method: 'POST', body: JSON.stringify(input) }),
  goodsReceipt: (token: string, id: string, input: Record<string, unknown>) => request(token, `/${id}/goods-receipts`, { method: 'POST', body: JSON.stringify(input) }),
}
