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
  return {
    approve: pending && can('finance_requests.review'),
    reject: pending && can('finance_requests.review'),
    execute: executable && can('finance_requests.execute'),
  }
}

export function financeRequestConfirmation(request: FinanceApprovalRequest, action: ConfirmationAction) {
  const patient = request.patient_name
    ? `${request.patient_name}${request.patient_file_number ? ` · ${request.patient_file_number}` : ''}`
    : request.patient_file_number ?? 'غير مرتبط بمريض'
  const source = request.source_payment_reference ?? request.source_credit_reference ?? 'لا يوجد مرجع مصدر متاح'
  const status = request.status === 'PENDING' ? 'في انتظار المراجعة' : 'معتمد — لم يُنفذ بعد'
  const amount = `${request.amount} ج.م`
  const method = request.payment_method ? methodLabels[request.payment_method] : 'غير محددة في الطلب'
  const requestLabel = requestTypeLabels[request.request_type]
  const isRefund = request.request_type === 'PAYMENT_REFUND' || request.request_type === 'CREDIT_REFUND'
  return {
    title: action === 'APPROVE' ? `اعتماد طلب ${requestLabel}؟` : `تنفيذ طلب ${requestLabel} المعتمد؟`,
    confirmLabel: action === 'APPROVE' ? 'اعتماد الطلب فقط' : isRefund ? 'تنفيذ الاسترداد' : 'تنفيذ الحركة المعتمدة',
    effect: action === 'APPROVE'
      ? isRefund
        ? 'الاعتماد لا يعيد المال للمريض. التنفيذ المالي خطوة منفصلة ومصرح بها.'
        : 'الاعتماد يغيّر حالة الطلب فقط ولا ينفذ أثرًا ماليًا. التنفيذ خطوة منفصلة ومصرح بها.'
      : isRefund
        ? `سيتم تنفيذ أثر مالي بقيمة ${amount} باستخدام ${method}. راجع البيانات قبل التأكيد.`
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
