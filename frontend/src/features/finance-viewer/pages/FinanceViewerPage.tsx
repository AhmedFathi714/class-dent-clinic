import { useMemo, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { BadgeDollarSign, ChevronLeft, ChevronRight, LockKeyhole, ReceiptText } from 'lucide-react'
import { useSearchParams } from 'react-router-dom'
import { TableToolbar } from '../../../shared/components/TableToolbar'
import { Button } from '../../../shared/components/ui/Button'
import { Card } from '../../../shared/components/ui/Card'
import { useAuth } from '../../auth/hooks/useAuth'
import {
  financeViewerApi,
  type FinanceViewerEventKind,
  type FinanceViewerFilters,
  type FinanceViewerTransaction,
} from '../api/financeViewerApi'

const eventLabels: Record<FinanceViewerEventKind, string> = {
  PAYMENT_RECEIPT: 'دفعة مريض', PREPAYMENT_RECEIPT: 'رصيد مقدم', PAYMENT_REVERSAL: 'عكس دفعة', PAYMENT_REFUND: 'استرداد دفعة',
  CREDIT_REFUND: 'استرداد رصيد مقدم', CREDIT_APPLICATION: 'استخدام رصيد مقدم', FINANCIAL_ADJUSTMENT: 'تسوية مالية', EXPENSE: 'مصروف',
  EXPENSE_REVERSAL: 'عكس مصروف', CASH_MOVEMENT_IN: 'إيداع نقدي', CASH_MOVEMENT_OUT: 'سحب نقدي', CASH_MOVEMENT_REVERSAL_IN: 'عكس سحب نقدي',
  CASH_MOVEMENT_REVERSAL_OUT: 'عكس إيداع نقدي', SUPPLIER_PAYMENT: 'دفعة مورد', SUPPLIER_PAYMENT_REVERSAL: 'عكس دفعة مورد', SUPPLIER_REFUND: 'استرداد من مورد',
}
const methodLabels: Record<string, string> = { CASH: 'نقدي', CARD: 'بطاقة', INSTAPAY: 'InstaPay', BANK_TRANSFER: 'تحويل بنكي', ELECTRONIC_WALLET: 'محفظة إلكترونية' }
const statusLabels: Record<string, string> = { POSTED: 'مثبتة', REVERSED: 'معكوسة', PENDING: 'قيد المراجعة', APPROVED: 'مقبولة', READY_TO_EXECUTE: 'جاهزة للتنفيذ', OPEN: 'مفتوح', CLOSED: 'مغلق' }

function cairoDate(offset = 0) {
  const value = new Date()
  value.setDate(value.getDate() + offset)
  return value.toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' })
}

export function FinanceViewerPage() {
  const { accessToken, authorizationScopeKey, currentUser } = useAuth()
  const [search, setSearch] = useSearchParams()
  const filters = useMemo<FinanceViewerFilters>(() => ({
    from: search.get('from') ?? cairoDate(-6),
    to: search.get('to') ?? cairoDate(),
    branchId: search.get('branchId') || undefined,
  }), [search])
  const [draft, setDraft] = useState(filters)
  const page = Math.max(1, Number(search.get('page') ?? 1) || 1)
  const queryKey = [authorizationScopeKey, filters.from, filters.to, filters.branchId ?? 'all']
  const overview = useQuery({
    queryKey: ['finance-viewer-overview', ...queryKey],
    queryFn: ({ signal }) => financeViewerApi.overview(accessToken!, filters, signal),
    enabled: Boolean(accessToken),
  })
  const transactions = useQuery({
    queryKey: ['finance-viewer-transactions', ...queryKey, page],
    queryFn: ({ signal }) => financeViewerApi.transactions(accessToken!, filters, page, signal),
    enabled: Boolean(accessToken),
  })

  const apply = () => {
    const next = new URLSearchParams({ from: draft.from, to: draft.to })
    if (draft.branchId) next.set('branchId', draft.branchId)
    setSearch(next)
  }
  const clear = () => {
    const next = { from: cairoDate(-6), to: cairoDate(), branchId: undefined }
    setDraft(next)
    setSearch({ from: next.from, to: next.to })
  }
  const setPage = (value: number) => {
    const next = new URLSearchParams(search)
    next.set('page', String(value))
    setSearch(next)
  }
  const data = overview.data
  const pendingCount = data?.pendingApprovals.reduce((total, item) => total + item.count, 0) ?? 0

  return <div className="page-container min-w-0 pb-10">
    <header className="flex flex-col gap-4 border-b border-black/[0.07] pb-5 sm:flex-row sm:items-start sm:justify-between">
      <div>
        <h1 className="flex items-center gap-3 text-3xl font-bold"><BadgeDollarSign className="size-7 text-gold-600" />نظرة مالية</h1>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-ink-500">عرض مالي للقراءة فقط، يقتصر على الفروع المصرح بها وحركة الفترة المحددة.</p>
      </div>
      <div className="flex items-center gap-2 rounded-xl bg-black/[0.035] px-3 py-2 text-xs font-semibold text-ink-600"><LockKeyhole className="size-4" />لا توجد إجراءات تعديل أو اعتماد</div>
    </header>

    <div className="mt-5"><TableToolbar active onClear={clear}>
      <Field label="من"><input className="field min-w-36" type="date" value={draft.from} onChange={(event) => setDraft({ ...draft, from: event.target.value })} /></Field>
      <Field label="إلى"><input className="field min-w-36" type="date" value={draft.to} onChange={(event) => setDraft({ ...draft, to: event.target.value })} /></Field>
      <Field label="الفرع"><select className="field min-w-48" value={draft.branchId ?? ''} onChange={(event) => setDraft({ ...draft, branchId: event.target.value || undefined })}><option value="">كل الفروع المصرح بها</option>{currentUser?.branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}</select></Field>
      <Button size="sm" onClick={apply}>تطبيق</Button>
    </TableToolbar></div>

    {(overview.isLoading || transactions.isLoading) && <LoadingState />}
    {(overview.isError || transactions.isError) && <Card className="mt-5 p-8 text-center" role="alert"><p className="font-bold text-danger">تعذر تحميل النظرة المالية</p><p className="mt-2 text-sm text-ink-500">راجع الاتصال أو نطاق التاريخ، ثم أعد المحاولة.</p></Card>}

    {data && transactions.data && <div className="mt-6 space-y-7">
      <section aria-labelledby="finance-summary-title">
        <SectionTitle id="finance-summary-title" title="ملخص حركة الفترة" note="المبالغ الأصلية وعمليات العكس تظهر كبنود منفصلة؛ لا يتم عرض رقم صافي غير معتمد." />
        <div className="mt-3 divide-y divide-black/[0.06] rounded-card border border-black/[0.06] bg-cream-50 px-4 shadow-soft sm:grid sm:grid-cols-4 sm:divide-x sm:divide-x-reverse sm:divide-y-0">
          <SummaryLine label="إجمالي المستلم" value={money(data.moneyReceived)} />
          <SummaryLine label="إجمالي المصروفات الأصلية" value={money(data.eventTotals.EXPENSE ?? '0')} />
          <SummaryLine label="دفعات الموردين" value={money(data.eventTotals.SUPPLIER_PAYMENT ?? '0')} />
          <SummaryLine label="طلبات مالية معلقة" value={String(pendingCount)} />
        </div>
        {!!data.pendingApprovals.length && <div className="mt-3 flex flex-wrap gap-2" aria-label="حالات الطلبات المالية">{data.pendingApprovals.map((item) => <span key={item.status} className="rounded-lg bg-black/[0.04] px-3 py-2 text-xs font-semibold">{statusLabels[item.status] ?? item.status}: <span className="number-ltr">{item.count}</span></span>)}</div>}
      </section>

      <section aria-labelledby="cash-days-title">
        <SectionTitle id="cash-days-title" title="ملخص اليومية النقدية" note="حالة اليومية والأرصدة المسجلة لكل فرع داخل الفترة." />
        <DataTable headers={['التاريخ', 'الفرع', 'الحالة', 'رصيد الفتح', 'المتوقع', 'الفعلي', 'الفرق']} rows={data.cashDays.map((day) => [day.businessDate, day.branchName, statusLabels[day.status] ?? day.status, money(day.openingCash), nullableMoney(day.expectedCash), nullableMoney(day.actualCash), nullableMoney(day.variance)])} empty="لا توجد يوميات نقدية في الفترة." />
      </section>

      <section aria-labelledby="transactions-title">
        <SectionTitle id="transactions-title" title="سجل العمليات المالية" note={`${transactions.data.total} عملية مصرح بعرضها. بيانات المريض مقتصرة على الاسم ورقم الملف عند الحاجة.`} />
        <TransactionTable rows={transactions.data.items} />
        {transactions.data.totalPages > 1 && <div className="mt-4 flex items-center justify-between">
          <Button size="sm" variant="secondary" disabled={page <= 1} icon={<ChevronRight className="size-4" />} onClick={() => setPage(page - 1)}>السابق</Button>
          <span className="text-xs font-semibold text-ink-500">صفحة {page} من {transactions.data.totalPages}</span>
          <Button size="sm" variant="secondary" disabled={page >= transactions.data.totalPages} icon={<ChevronLeft className="size-4" />} onClick={() => setPage(page + 1)}>التالي</Button>
        </div>}
      </section>
    </div>}
  </div>
}

function TransactionTable({ rows }: { rows: FinanceViewerTransaction[] }) {
  return <DataTable headers={['النوع', 'المرجع', 'المريض / الملف', 'المبلغ', 'الوسيلة', 'الحالة', 'الفرع', 'سجلها', 'الوقت']} rows={rows.map((row) => [
    eventLabels[row.eventKind], row.reference,
    row.patientName ? <span><b className="block">{row.patientName}</b><span className="text-xs text-ink-500">{row.fileNumber ?? 'بدون رقم ملف'}</span></span> : '—',
    <span className={row.direction === 'OUTFLOW' ? 'text-danger' : row.direction === 'INFLOW' ? 'text-success' : ''}>{money(row.amount)}</span>,
    row.method ? (methodLabels[row.method] ?? row.method) : 'غير نقدية', statusLabels[row.status] ?? row.status, row.branchName, row.actorName, localDateTime(row.occurredAt),
  ])} empty="لا توجد عمليات مالية مصرح بها في الفترة." />
}

function LoadingState() { return <div className="mt-6 space-y-3" aria-label="جاري تحميل البيانات المالية"><div className="h-24 animate-pulse rounded-card bg-black/[0.05]" /><div className="h-52 animate-pulse rounded-card bg-black/[0.04]" /></div> }
function SectionTitle({ id, title, note }: { id: string; title: string; note: string }) { return <div><h2 id={id} className="section-title">{title}</h2><p className="mt-1 text-xs leading-5 text-ink-500">{note}</p></div> }
function SummaryLine({ label, value }: { label: string; value: string }) { return <div className="flex items-center justify-between gap-4 py-4 sm:block sm:px-4"><p className="text-xs font-semibold text-ink-500">{label}</p><b className="number-ltr mt-1 block text-xl">{value}</b></div> }
function Field({ label, children }: { label: string; children: ReactNode }) { return <label className="text-xs font-bold">{label}<div className="mt-1.5">{children}</div></label> }
function DataTable({ headers, rows, empty }: { headers: string[]; rows: ReactNode[][]; empty: string }) { return <Card className="mt-3 overflow-hidden p-0"><div className="overflow-x-auto"><table className="w-full min-w-[880px] text-sm"><thead className="bg-black/[0.035] text-ink-500"><tr>{headers.map((header) => <th key={header} className="p-3 text-right font-semibold">{header}</th>)}</tr></thead><tbody>{rows.map((row, index) => <tr key={index} className="border-t border-black/[0.06]">{row.map((cell, cellIndex) => <td key={cellIndex} className="p-3 font-medium">{cell}</td>)}</tr>)}</tbody></table>{!rows.length && <div className="grid min-h-32 place-items-center p-6 text-center text-sm text-ink-500"><ReceiptText className="mb-2 size-5" />{empty}</div>}</div></Card> }
function money(value: string) { return `${new Intl.NumberFormat('ar-EG', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(value))} ج.م` }
function nullableMoney(value: string | null) { return value === null ? '—' : money(value) }
function localDateTime(value: string) { return new Date(value).toLocaleString('ar-EG', { timeZone: 'Africa/Cairo', dateStyle: 'short', timeStyle: 'short' }) }
