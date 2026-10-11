import { ArrowLeft, ShieldCheck } from 'lucide-react'
import { Card } from '../../../shared/components/ui/Card'

interface FinancialAuditChangeProps {
  originalAmount: number
  changedAmount: number
  changedBy: string
  reason: string
}

const money = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })

export function FinancialAuditChange({ originalAmount, changedAmount, changedBy, reason }: FinancialAuditChangeProps) {
  return <Card className="border-warning/20 bg-warning/[0.045] p-4">
    <div className="flex items-center gap-2 text-sm font-bold text-ink-950"><ShieldCheck className="size-4 text-warning" />سجل تعديل مالي</div>
    <div className="mt-3 flex items-center gap-3"><span className="number-ltr rounded-lg bg-white px-3 py-2 text-sm text-ink-500 line-through">{money.format(originalAmount)} ج.م</span><ArrowLeft className="size-4 text-ink-400" /><span className="number-ltr rounded-lg bg-white px-3 py-2 text-sm font-bold text-ink-950">{money.format(changedAmount)} ج.م</span></div>
    <dl className="mt-3 grid gap-2 text-xs sm:grid-cols-2"><div><dt className="text-ink-500">تم التعديل بواسطة</dt><dd className="mt-1 font-semibold text-ink-800">{changedBy}</dd></div><div><dt className="text-ink-500">السبب</dt><dd className="mt-1 font-semibold text-ink-800">{reason}</dd></div></dl>
  </Card>
}
