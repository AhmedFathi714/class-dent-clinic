import { useMemo, useState } from 'react'
import { CheckCircle2, CircleDollarSign, LockKeyhole, Minus, Plus } from 'lucide-react'
import { Button } from '../../../shared/components/ui/Button'
import { Card } from '../../../shared/components/ui/Card'
import { Input } from '../../../shared/components/ui/Input'
import { cn } from '../../../shared/lib/cn'
import { dailyClosing } from '../data/mockReceptionWorkspaces'

const money = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })

export function ReceptionDailyClosingPage() {
  const [actualCash, setActualCash] = useState('')
  const [notes, setNotes] = useState('')
  const [closed, setClosed] = useState(false)
  const expectedCash = useMemo(() => dailyClosing.openingCash + dailyClosing.cashPatientPayments + dailyClosing.cashInMovements - dailyClosing.cashExpenses - dailyClosing.cashOutMovements, [])
  const actual = Number(actualCash || 0)
  const difference = actual - expectedCash

  const rows = [
    { label: 'رصيد بداية اليوم', value: dailyClosing.openingCash, sign: null },
    { label: 'مدفوعات المرضى النقدية', value: dailyClosing.cashPatientPayments, sign: 'plus' },
    { label: 'حركات Cash In', value: dailyClosing.cashInMovements, sign: 'plus' },
    { label: 'المصروفات النقدية', value: dailyClosing.cashExpenses, sign: 'minus' },
    { label: 'حركات Cash Out', value: dailyClosing.cashOutMovements, sign: 'minus' },
  ]

  return <div className="page-container max-w-[1180px]">
    <header><p className="mb-2 flex items-center gap-2 text-sm font-semibold text-gold-500"><CircleDollarSign className="size-4" />إجراء نهاية اليوم</p><h1 className="text-2xl font-bold text-ink-950 sm:text-3xl">اليومية</h1><p className="mt-2 text-sm text-ink-500">مطابقة النقد الفعلي مع الرصيد المتوقع ثم إغلاق اليوم.</p></header>

    {closed && <div className="mt-6 flex items-center gap-3 rounded-2xl border border-success/20 bg-success/[0.07] p-4 text-success"><LockKeyhole className="size-5" /><div><p className="font-bold">تم إغلاق اليومية</p><p className="mt-1 text-xs">أصبحت بيانات اليوم للقراءة فقط ولا يمكن لموظف الاستقبال تغييرها.</p></div></div>}

    <div className="mt-7 grid gap-5 lg:grid-cols-[1.15fr_0.85fr]">
      <Card className="overflow-hidden"><div className="border-b border-black/[0.06] p-5 sm:p-6"><h2 className="section-title">حساب النقد المتوقع</h2><p className="section-description">الحركات النقدية فقط تدخل في المعادلة.</p></div><div className="divide-y divide-black/[0.06] px-5 sm:px-6">{rows.map((row) => <div key={row.label} className="flex items-center justify-between gap-4 py-4"><span className="flex items-center gap-2 text-sm text-ink-700">{row.sign === 'plus' && <Plus className="size-4 text-success" />}{row.sign === 'minus' && <Minus className="size-4 text-danger" />}{row.label}</span><span className={cn('number-ltr text-right text-base font-bold', row.sign === 'plus' && 'text-success', row.sign === 'minus' && 'text-danger')}>{money.format(row.value)} ج.م</span></div>)}</div><div className="flex items-center justify-between bg-ink-950 p-5 text-white sm:px-6"><span className="font-semibold">النقد المتوقع</span><span className="number-ltr text-right text-2xl font-bold text-gold-400">{money.format(expectedCash)} ج.م</span></div></Card>

      <Card className="p-5 sm:p-6"><h2 className="section-title">المطابقة والإغلاق</h2><p className="section-description">أدخلي المبلغ الموجود فعليًا في الخزنة.</p><div className="mt-6"><Input type="number" min="0" label="النقد الفعلي" placeholder="0" value={actualCash} onChange={(event) => setActualCash(event.target.value)} disabled={closed} /></div><div className={cn('mt-4 rounded-xl p-4', !actualCash ? 'bg-ink-950/[0.04]' : difference === 0 ? 'bg-success/[0.08]' : 'bg-danger/[0.07]')}><p className="text-xs text-ink-500">الفرق = الفعلي − المتوقع</p><p className={cn('number-ltr mt-1 text-right text-2xl font-bold', difference === 0 ? 'text-success' : 'text-danger')}>{actualCash ? money.format(difference) : '—'} <span className="font-arabic text-xs">ج.م</span></p></div><label className="mt-5 block text-sm font-semibold text-ink-700">ملاحظات الإغلاق<textarea rows={4} value={notes} onChange={(event) => setNotes(event.target.value)} disabled={closed} placeholder="سبب الفرق أو أي ملاحظة بنهاية اليوم..." className="focus-ring mt-2 w-full resize-none rounded-xl border border-black/10 bg-white p-3.5 text-sm disabled:bg-black/[0.03]" /></label><Button className="mt-5 w-full" size="lg" disabled={!actualCash || closed} onClick={() => setClosed(true)} icon={closed ? <LockKeyhole className="size-4" /> : <CheckCircle2 className="size-4" />}>{closed ? 'اليوم مغلق' : 'إغلاق اليوم'}</Button></Card>
    </div>
  </div>
}
