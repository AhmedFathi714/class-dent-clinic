import {
  ArrowLeft,
  Banknote,
  CalendarDays,
  ChevronLeft,
  CircleDollarSign,
  Clock3,
  CreditCard,
  Landmark,
  LockKeyhole,
  Plus,
  ReceiptText,
  Search,
  TrendingDown,
  TrendingUp,
  WalletCards,
} from 'lucide-react'
import { Badge } from '../../../shared/components/ui/Badge'
import { Button } from '../../../shared/components/ui/Button'
import { Card } from '../../../shared/components/ui/Card'
import { DataTable, type TableColumn } from '../../../shared/components/ui/DataTable'
import { SectionHeader } from '../../../shared/components/ui/SectionHeader'
import { StatCard } from '../../../shared/components/ui/StatCard'
import {
  dashboardSummary,
  paymentBreakdown,
  recentTransactions,
  type PaymentMethod,
  type ReceptionTransaction,
} from '../data/mockDashboard'

const moneyFormatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })

function formatMoney(value: number) {
  return moneyFormatter.format(value)
}

const methodIcons: Record<PaymentMethod, typeof Banknote> = {
  'كاش': Banknote,
  'بطاقة': CreditCard,
  'InstaPay': WalletCards,
  'تحويل بنكي': Landmark,
}

const transactionColumns: TableColumn<ReceptionTransaction>[] = [
  {
    key: 'transaction',
    header: 'العملية',
    render: (transaction) => (
      <div className="flex items-center gap-3">
        <span className={`grid size-10 place-items-center rounded-xl ${transaction.type === 'revenue' ? 'bg-success/10 text-success' : 'bg-danger/10 text-danger'}`}>
          {transaction.type === 'revenue' ? <TrendingUp className="size-[18px]" /> : <TrendingDown className="size-[18px]" />}
        </span>
        <div>
          <p className="font-semibold text-ink-950">{transaction.patientName}</p>
          <p className="number-ltr mt-1 text-right text-xs text-ink-500">{transaction.patientFile ?? transaction.id}</p>
        </div>
      </div>
    ),
  },
  {
    key: 'description',
    header: 'البيان',
    render: (transaction) => transaction.description,
  },
  {
    key: 'paymentMethod',
    header: 'طريقة الدفع',
    render: (transaction) => {
      const Icon = methodIcons[transaction.paymentMethod]
      return <span className="inline-flex items-center gap-2"><Icon className="size-4 text-ink-500" />{transaction.paymentMethod}</span>
    },
  },
  {
    key: 'time',
    header: 'الوقت',
    render: (transaction) => <span className="number-ltr text-xs">{transaction.time}</span>,
  },
  {
    key: 'type',
    header: 'النوع',
    render: (transaction) => (
      <Badge tone={transaction.type === 'revenue' ? 'success' : 'danger'}>
        {transaction.type === 'revenue' ? 'تحصيل' : 'مصروف'}
      </Badge>
    ),
  },
  {
    key: 'amount',
    header: 'المبلغ',
    className: 'text-left',
    render: (transaction) => (
      <p className={`number-ltr text-left font-bold ${transaction.type === 'expense' ? 'text-danger' : 'text-ink-950'}`}>
        {transaction.type === 'expense' ? '-' : '+'}{formatMoney(transaction.amount)} <span className="font-arabic text-xs font-medium">ج.م</span>
      </p>
    ),
  },
]

function DashboardHeader() {
  const arabicDate = new Intl.DateTimeFormat('ar-EG', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date())

  return (
    <div className="flex flex-col justify-between gap-5 xl:flex-row xl:items-end">
      <div>
        <p className="mb-2 text-sm font-semibold text-gold-500">اليومية الحالية</p>
        <h1 className="text-2xl font-bold tracking-tight text-ink-950 sm:text-3xl">لوحة الاستقبال</h1>
        <p className="mt-2 text-sm text-ink-500">ملخص حركة التحصيل والمصروفات لليوم.</p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex min-h-12 flex-1 items-center gap-3 rounded-xl border border-black/[0.07] bg-cream-50 px-4 shadow-sm sm:flex-none">
          <CalendarDays className="size-[18px] text-gold-500" />
          <div>
            <p className="text-[10px] font-medium text-ink-500">تاريخ اليومية</p>
            <p className="mt-0.5 text-sm font-semibold text-ink-950">{arabicDate}</p>
          </div>
        </div>
        <Button size="lg" icon={<Plus className="size-[18px]" />}>إضافة عملية</Button>
      </div>
    </div>
  )
}

function PaymentBreakdownCard() {
  return (
    <Card className="p-5 sm:p-6">
      <SectionHeader
        title="الإيراد حسب طريقة الدفع"
        description="إجمالي تحصيل اليوم موزع على وسائل الدفع"
        action={<Badge tone="neutral">{dashboardSummary.transactionCount} عملية</Badge>}
      />

      <div className="mt-7 grid gap-x-8 gap-y-6 md:grid-cols-2">
        {paymentBreakdown.map((item) => {
          const Icon = methodIcons[item.method]
          return (
            <div key={item.method}>
              <div className="mb-3 flex items-center justify-between gap-4">
                <div className="flex items-center gap-2.5">
                  <span className="grid size-9 place-items-center rounded-lg bg-ink-950/[0.045] text-ink-700"><Icon className="size-[17px]" /></span>
                  <span className="text-sm font-semibold text-ink-700">{item.method}</span>
                </div>
                <div className="text-left">
                  <span className="number-ltr text-base font-bold text-ink-950">{formatMoney(item.amount)}</span>
                  <span className="mr-1 text-[11px] text-ink-500">ج.م</span>
                </div>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-cream-200/80" dir="ltr">
                <div className={`h-full rounded-full ${item.colorClass}`} style={{ width: `${item.percentage}%` }} />
              </div>
              <p className="number-ltr mt-2 text-right text-[11px] font-semibold text-ink-500">{item.percentage}%</p>
            </div>
          )
        })}
      </div>

      <div className="mt-7 flex items-center justify-between border-t border-black/[0.06] pt-5">
        <span className="text-sm text-ink-500">إجمالي الإيراد</span>
        <p className="number-ltr text-xl font-bold text-ink-950">{formatMoney(dashboardSummary.revenue)} <span className="font-arabic text-xs font-medium text-ink-500">ج.م</span></p>
      </div>
    </Card>
  )
}

function ActionPanel() {
  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-1">
      <Card className="p-5 sm:p-6">
        <SectionHeader title="إضافة عملية" description="سجّلي الحركة الجديدة بسرعة" />
        <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2">
          <button type="button" className="focus-ring group flex min-h-[112px] flex-col items-start justify-between rounded-xl bg-ink-950 p-4 text-right text-white transition hover:-translate-y-0.5 hover:bg-ink-900">
            <span className="grid size-9 place-items-center rounded-lg bg-gold-400 text-ink-950"><CircleDollarSign className="size-[18px]" /></span>
            <span className="flex w-full items-center justify-between text-sm font-semibold">تحصيل جديد<ChevronLeft className="size-4 text-gold-400 transition group-hover:-translate-x-1" /></span>
          </button>
          <button type="button" className="focus-ring group flex min-h-[112px] flex-col items-start justify-between rounded-xl border border-black/[0.08] bg-white p-4 text-right transition hover:-translate-y-0.5 hover:border-gold-400/50">
            <span className="grid size-9 place-items-center rounded-lg bg-warning/10 text-warning"><ReceiptText className="size-[18px]" /></span>
            <span className="flex w-full items-center justify-between text-sm font-semibold text-ink-950">مصروف جديد<ChevronLeft className="size-4 text-ink-500 transition group-hover:-translate-x-1" /></span>
          </button>
        </div>
      </Card>

      <div className="relative overflow-hidden rounded-card bg-gold-400 p-5 text-ink-950 shadow-soft sm:p-6">
        <div className="absolute -bottom-16 -left-12 size-44 rounded-full border-[28px] border-white/10" />
        <div className="relative flex items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold text-ink-950/60"><Clock3 className="size-4" />اليومية مفتوحة منذ 08:47 ص</div>
            <h2 className="mt-3 text-lg font-bold">إغلاق الخزنة اليومية</h2>
            <p className="mt-1.5 text-sm leading-6 text-ink-950/65">راجعي رصيد الكاش والمعاملات قبل الإغلاق.</p>
          </div>
          <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-ink-950 text-gold-400"><LockKeyhole className="size-5" /></span>
        </div>
        <div className="relative mt-6 flex items-center justify-between border-t border-ink-950/10 pt-4">
          <div>
            <p className="text-[11px] font-medium text-ink-950/55">الكاش المتوقع</p>
            <p className="number-ltr mt-1 text-lg font-bold">{formatMoney(dashboardSummary.currentCash)} <span className="font-arabic text-[11px]">ج.م</span></p>
          </div>
          <Button variant="primary" size="sm">مراجعة وإغلاق</Button>
        </div>
      </div>
    </div>
  )
}

export function ReceptionDashboardPage() {
  return (
    <div className="page-container">
      <DashboardHeader />

      <section className="mt-7 grid gap-4 sm:grid-cols-2 2xl:grid-cols-4">
        <StatCard label="إيرادات اليوم" value={`${formatMoney(dashboardSummary.revenue)} ج.م`} icon={TrendingUp} note="32 عملية تحصيل" trend="up" />
        <StatCard label="مصروفات اليوم" value={`${formatMoney(dashboardSummary.expenses)} ج.م`} icon={TrendingDown} note="6 عمليات مصروف" />
        <StatCard label="صافي اليوم" value={`${formatMoney(dashboardSummary.net)} ج.م`} icon={CircleDollarSign} note="بعد خصم المصروفات" featured />
        <StatCard label="الكاش الحالي" value={`${formatMoney(dashboardSummary.currentCash)} ج.م`} icon={Banknote} note={`رصيد افتتاحي ${formatMoney(dashboardSummary.openingCash)} ج.م`} />
      </section>

      <section className="mt-6 grid gap-6 xl:grid-cols-[minmax(0,1.55fr)_minmax(330px,0.85fr)]">
        <PaymentBreakdownCard />
        <ActionPanel />
      </section>

      <section className="mt-6">
        <Card className="overflow-hidden">
          <div className="flex flex-col gap-4 px-5 py-5 sm:flex-row sm:items-end sm:justify-between sm:px-6">
            <SectionHeader title="معاملات اليوم" description="آخر الحركات المسجلة في اليومية الحالية" />
            <div className="flex items-center gap-2">
              <button type="button" aria-label="البحث في المعاملات" className="focus-ring grid size-10 place-items-center rounded-xl border border-black/[0.07] bg-white text-ink-500 hover:text-ink-950">
                <Search className="size-[18px]" />
              </button>
              <Button variant="ghost" size="sm" className="group" icon={<ArrowLeft className="size-4 transition group-hover:-translate-x-1" />}>عرض اليومية كاملة</Button>
            </div>
          </div>
          <DataTable columns={transactionColumns} rows={recentTransactions} getRowKey={(transaction) => transaction.id} />
        </Card>
      </section>

      <p className="mt-6 text-center text-xs text-ink-500">بيانات تجريبية · آخر تحديث منذ أقل من دقيقة</p>
    </div>
  )
}
