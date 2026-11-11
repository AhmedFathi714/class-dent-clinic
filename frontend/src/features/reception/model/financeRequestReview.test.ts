import { describe, expect, it } from 'vitest'
import type { FinanceApprovalRequest } from '../../journey/api/journeyApi'
import { financeRequestActions, financeRequestConfirmation } from './financeRequestReview'

const request: FinanceApprovalRequest = {
  id: 'request-1', branch_id: 'branch-1', patient_id: 'patient-1', patient_name: 'مريض تجريبي', patient_file_number: 'CD-001',
  request_type: 'PAYMENT_REFUND', amount: '150.00', category_id: null, category_name: null, payment_method: 'CASH',
  source_payment_id: 'payment-1', source_payment_reference: 'PAY-001', source_credit_id: null, source_credit_reference: null,
  charge_id: null, paid_to: null, description: null, note: 'طلب استرداد تجريبي', requested_business_date: '2026-10-29',
  status: 'PENDING', request_version: 1, requested_by_name: 'موظف تجريبي', created_at: '2026-10-29T10:00:00.000Z',
  reviewer_note: null, resulting_entity_type: null, resulting_entity_id: null,
  external_settlement_id: null, external_settlement_outcome: null, external_transfer_reference_masked: null,
  external_recipient_identifier_masked: null, external_sending_account_masked: null, external_transferred_at: null,
  external_reconciliation_id: null, external_reconciliation_outcome: null, external_statement_reference_masked: null, external_reconciled_at: null,
}

describe('finance request review presentation', () => {
  it('hides review and rejection from users without review permission', () => {
    expect(financeRequestActions(request, () => false)).toEqual({ approve: false, reject: false, recordSettlement: false, reconcile: false, execute: false })
  })

  it('keeps review and execution as distinct permissions and states', () => {
    expect(financeRequestActions(request, (permission) => permission === 'finance_requests.review')).toEqual({ approve: true, reject: true, recordSettlement: false, reconcile: false, execute: false })
    expect(financeRequestActions({ ...request, status: 'APPROVED' }, (permission) => permission === 'finance_requests.execute')).toEqual({ approve: false, reject: false, recordSettlement: false, reconcile: false, execute: true })
  })

  it('describes approval without claiming that money was returned', () => {
    const confirmation = financeRequestConfirmation(request, 'APPROVE')
    expect(confirmation.details).toEqual(expect.arrayContaining([
      ['المريض', 'مريض تجريبي · CD-001'],
      ['المبلغ', '150.00 ج.م'],
      ['المصدر', 'PAY-001'],
      ['السبب', 'طلب استرداد تجريبي'],
      ['مقدم الطلب', 'موظف تجريبي'],
    ]))
    expect(confirmation.effect).toContain('لا يعيد المال')
  })

  it('describes execution as the separate financial action with method and amount', () => {
    const confirmation = financeRequestConfirmation({ ...request, status: 'APPROVED' }, 'EXECUTE')
    expect(confirmation.effect).toContain('150.00 ج.م')
    expect(confirmation.effect).toContain('نقدي')
  })

  it('uses accurate generic wording for a non-refund financial request', () => {
    const discount = { ...request, request_type: 'DISCOUNT' as const, status: 'APPROVED' as const }
    const confirmation = financeRequestConfirmation(discount, 'EXECUTE')
    expect(confirmation.title).toContain('خصم')
    expect(confirmation.title).not.toContain('استرداد')
    expect(confirmation.confirmLabel).toBe('تنفيذ الحركة المعتمدة')
  })

  it('keeps an InstaPay refund in explicit transfer, reconciliation, then posting states', () => {
    const instapay = { ...request, payment_method: 'INSTAPAY' as const, status: 'APPROVED' as const }
    expect(financeRequestActions(instapay, () => true)).toMatchObject({ recordSettlement: true, reconcile: false, execute: false })
    const transferred = { ...instapay, external_settlement_id: 'settlement-1', external_transfer_reference_masked: '••••F001' }
    expect(financeRequestActions(transferred, () => true)).toMatchObject({ recordSettlement: false, reconcile: true, execute: false })
    const matched = { ...transferred, status: 'READY_TO_EXECUTE' as const, external_reconciliation_id: 'reconciliation-1', external_reconciliation_outcome: 'MATCHED' as const }
    expect(financeRequestActions(matched, () => true)).toMatchObject({ recordSettlement: false, reconcile: false, execute: true })
    expect(financeRequestConfirmation(matched, 'EXECUTE').effect).toContain('ليس تحققًا آليًا')
  })
})
