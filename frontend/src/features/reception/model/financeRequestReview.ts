import type { FinanceApprovalRequest, PaymentMethod } from '../../journey/api/journeyApi'

type Permission = 'finance_requests.review' | 'finance_requests.execute'
type ConfirmationAction = 'APPROVE' | 'EXECUTE'

const methodLabels: Record<PaymentMethod, string> = {
  CASH: 'نقدي',
  CARD: 'بطاقة',
  INSTAPAY: 'InstaPay',
  BANK_TRANSFER: 'تحويل بنكي',
  ELECTRONIC_WALLET: 'محفظة إلكترونية',
}

const requestTypeLabels: Record<FinanceApprovalRequest['request_type'], string> = {
  CLOSED_DAY_EXPENSE: 'مصروف يوم مغلق',
  PAYMENT_REFUND: 'استرداد تحصيل',
  CREDIT_REFUND: 'استرداد رصيد مقدم',
  DISCOUNT: 'خصم',
  WRITE_OFF: 'شطب رصيد',
  CHARGE_CORRECTION: 'تصحيح مبلغ علاج',
  PAYMENT_REVERSAL: 'عكس تحصيل',
}

export function financeRequestActions(request: FinanceApprovalRequest, can: (permission: Permission) => boolean) {
  const pending = request.status === 'PENDING'
  const executable = request.status === 'APPROVED' || request.status === 'READY_TO_EXECUTE'
  const isInstapayRefund = (request.request_type === 'PAYMENT_REFUND' || request.request_type === 'CREDIT_REFUND') && request.payment_method === 'INSTAPAY'
  const canExecute = can('finance_requests.execute')
  return {
    approve: pending && can('finance_requests.review'),
    reject: pending && can('finance_requests.review'),
    recordSettlement: isInstapayRefund && request.status === 'APPROVED' && !request.external_settlement_id && canExecute,
    reconcile: isInstapayRefund && request.status === 'APPROVED' && Boolean(request.external_settlement_id) && canExecute,
    execute: executable && canExecute && (!isInstapayRefund || (request.status === 'READY_TO_EXECUTE' && request.external_reconciliation_outcome === 'MATCHED')),
  }
}

export function financeRequestConfirmation(request: FinanceApprovalRequest, action: ConfirmationAction) {
  const patient = request.patient_name
    ? `${request.patient_name}${request.patient_file_number ? ` · ${request.patient_file_number}` : ''}`
    : request.patient_file_number ?? 'غير مرتبط بمريض'
  const source = request.source_payment_reference ?? request.source_credit_reference ?? 'لا يوجد مرجع مصدر متاح'
  const status = request.status === 'PENDING'
    ? 'في انتظار المراجعة'
    : request.payment_method === 'INSTAPAY' && !request.external_settlement_id
      ? 'معتمد — في انتظار التحويل الخارجي'
      : request.payment_method === 'INSTAPAY' && request.external_reconciliation_outcome === 'DISCREPANCY'
        ? 'التحويل مسجل — توجد مطابقة بفارق وتحتاج مراجعة'
        : request.payment_method === 'INSTAPAY' && request.external_reconciliation_outcome === 'MATCHED'
          ? 'مطابق — جاهز للترحيل'
          : request.payment_method === 'INSTAPAY'
            ? 'التحويل مسجل — في انتظار المطابقة'
          : 'معتمد — لم يُنفذ بعد'
  const amount = `${request.amount} ج.م`
  const method = request.payment_method ? methodLabels[request.payment_method] : 'غير محددة في الطلب'
  const requestLabel = requestTypeLabels[request.request_type]
  const isRefund = request.request_type === 'PAYMENT_REFUND' || request.request_type === 'CREDIT_REFUND'
  return {
    title: action === 'APPROVE' ? `اعتماد طلب ${requestLabel}؟` : `تنفيذ طلب ${requestLabel} المعتمد؟`,
    confirmLabel: action === 'APPROVE' ? 'اعتماد الطلب فقط' : isRefund ? 'تنفيذ الاسترداد' : 'تنفيذ الحركة المعتمدة',
    effect: action === 'APPROVE'
      ? isRefund
        ? request.payment_method === 'INSTAPAY'
          ? 'الاعتماد لا يعيد المال ولا يغيّر الرصيد. التحويل يتم خارج النظام ثم يُسجل ويُطابق قبل الترحيل.'
          : 'الاعتماد لا يعيد المال للمريض. التنفيذ المالي خطوة منفصلة ومصرح بها.'
        : 'الاعتماد يغيّر حالة الطلب فقط ولا ينفذ أثرًا ماليًا. التنفيذ خطوة منفصلة ومصرح بها.'
      : isRefund
        ? request.payment_method === 'INSTAPAY'
          ? `سيتم ترحيل استرداد ${amount} بعد دليل تحويل ومطابقة بشرية. هذا ليس تحققًا آليًا من InstaPay.`
          : `سيتم تنفيذ أثر مالي بقيمة ${amount} باستخدام ${method}. راجع البيانات قبل التأكيد.`
        : `سيتم تنفيذ ${requestLabel} بأثر مالي قدره ${amount} باستخدام ${method}. راجع البيانات قبل التأكيد.`,
    details: [
      ['المريض', patient],
      ['المبلغ', amount],
      ['المصدر', source],
      ['السبب', request.note ?? request.description ?? 'لم يُسجل سبب متاح'],
      ['مقدم الطلب', request.requested_by_name],
      ['الحالة الحالية', status],
      ['وسيلة الدفع', method],
    ] as Array<[string, string]>,
  }
}
