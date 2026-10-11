import { cn } from '../../../shared/lib/cn'
import { getFinancialStatus, type PatientFinancialSummary } from '../data/mockTodayWorkspace'

const financialStatusMeta = {
  PAID: { label: 'مدفوع', className: 'bg-success/10 text-success' },
  PARTIAL: { label: 'مدفوع جزئيًا', className: 'bg-warning/10 text-warning' },
  UNPAID: { label: 'غير مدفوع', className: 'bg-danger/10 text-danger' },
  NO_AMOUNT_DUE: { label: 'لا يوجد مبلغ مطلوب', className: 'bg-ink-950/[0.06] text-ink-500' },
}

export function FinancialStatusBadge({ financial }: { financial: PatientFinancialSummary }) {
  const meta = financialStatusMeta[getFinancialStatus(financial)]

  return (
    <span className={cn('inline-flex rounded-full px-2.5 py-1 text-[11px] font-semibold', meta.className)}>
      {meta.label}
    </span>
  )
}
