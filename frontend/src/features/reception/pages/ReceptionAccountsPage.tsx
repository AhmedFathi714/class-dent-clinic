import { useState, type ReactNode } from 'react'
import { ArrowDownLeft, ArrowUpRight, Landmark, Plus, ReceiptText, WalletCards } from 'lucide-react'
import { Button } from '../../../shared/components/ui/Button'
import { Card } from '../../../shared/components/ui/Card'
import { cn } from '../../../shared/lib/cn'
import { FinancialAuditChange } from '../components/FinancialAuditChange'
import { cashMovements, expenses, patientPayments } from '../data/mockReceptionWorkspaces'

type AccountTab = 'payments' | 'expenses' | 'cash'
const money = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })
const tabs: Array<{ id: AccountTab; label: string; icon: typeof WalletCards }> = [
  { id: 'payments', label: 'المدفوعات', icon: WalletCards },
  { id: 'expenses', label: 'المصروفات', icon: ReceiptText },
  { id: 'cash', label: 'حركة الخزنة', icon: Landmark },
]

function TableShell({ headings, children }: { headings: string[]; children: ReactNode }) {
  return <div className="overflow-x-auto"><table className="w-full min-w-[900px] text-right"><thead className="border-y border-black/[0.06] bg-ink-950/[0.02]"><tr>{headings.map((heading) => <th key={heading} className="px-5 py-3.5 text-xs font-semibold text-ink-500">{heading}</th>)}</tr></thead><tbody>{children}</tbody></table></div>
}

export function ReceptionAccountsPage() {
  const [activeTab, setActiveTab] = useState<AccountTab>('payments')
  const actionLabel = activeTab === 'payments' ? 'تسجيل دفعة' : activeTab === 'expenses' ? 'تسجيل مصروف' : 'حركة خزنة جديدة'

  return <div className="page-container">
    <header className="flex flex-col justify-between gap-4 lg:flex-row lg:items-end"><div><p className="mb-2 flex items-center gap-2 text-sm font-semibold text-gold-500"><Landmark className="size-4" />عمليات الاستقبال المالية</p><h1 className="text-2xl font-bold text-ink-950 sm:text-3xl">الحسابات</h1><p className="mt-2 text-sm text-ink-500">المدفوعات والمصروفات وحركة النقد، كلٌ بتصنيفه الصحيح.</p></div><Button variant="gold" icon={<Plus className="size-4" />}>{actionLabel}</Button></header>

    <section className="mt-7"><Card className="overflow-hidden"><div className="flex gap-1 overflow-x-auto border-b border-black/[0.07] p-2 sm:p-3">{tabs.map((tab) => { const Icon = tab.icon; return <button key={tab.id} type="button" onClick={() => setActiveTab(tab.id)} className={cn('focus-ring flex min-h-11 shrink-0 items-center gap-2 rounded-xl px-4 text-sm font-semibold transition', activeTab === tab.id ? 'bg-ink-950 text-white' : 'text-ink-500 hover:bg-black/[0.035] hover:text-ink-950')}><Icon className={cn('size-4', activeTab === tab.id && 'text-gold-400')} />{tab.label}</button> })}</div>

      {activeTab === 'payments' && <><div className="p-5 sm:p-6"><h2 className="section-title">مدفوعات المرضى</h2><p className="section-description">كل دفعة مرتبطة بالمريض والبيان وطريقة الدفع.</p></div><TableShell headings={['المريض', 'البيان', 'المبلغ', 'طريقة الدفع', 'الوقت', 'سجّلها']}>{patientPayments.map((item) => <tr key={item.id} className="border-b border-black/[0.05] last:border-0"><td className="px-5 py-4"><p className="text-sm font-semibold">{item.patient}</p><p className="number-ltr mt-1 text-right text-xs text-ink-500">{item.fileNumber}</p></td><td className="px-5 py-4 text-sm">{item.description}</td><td className="number-ltr px-5 py-4 text-right text-base font-bold text-success">{money.format(item.amount)} ج.م</td><td className="px-5 py-4 text-sm">{item.method}</td><td className="number-ltr px-5 py-4 text-right text-sm">{item.time}</td><td className="px-5 py-4 text-sm">{item.createdBy}</td></tr>)}</TableShell></>}

      {activeTab === 'expenses' && <><div className="p-5 sm:p-6"><h2 className="section-title">مصروفات التشغيل</h2><p className="section-description">مصروفات مرتبطة بنشاط العيادة فقط، بدون حذف أو تعديل صامت.</p></div><TableShell headings={['التصنيف', 'المبلغ', 'طريقة الدفع', 'الملاحظة', 'سجّلها', 'الوقت']}>{expenses.map((item) => <tr key={item.id} className="border-b border-black/[0.05] last:border-0"><td className="px-5 py-4 text-sm font-semibold">{item.category}</td><td className="number-ltr px-5 py-4 text-right text-base font-bold text-danger">{money.format(item.amount)} ج.م</td><td className="px-5 py-4 text-sm">{item.method}</td><td className="px-5 py-4 text-sm">{item.note}</td><td className="px-5 py-4 text-sm">{item.createdBy}</td><td className="number-ltr px-5 py-4 text-right text-sm">{item.time}</td></tr>)}</TableShell></>}

      {activeTab === 'cash' && <><div className="p-5 sm:p-6"><h2 className="section-title">حركة الخزنة</h2><p className="section-description">إدخال أو إخراج نقدي لا يُصنّف تلقائيًا كإيراد أو مصروف.</p></div><div className="grid gap-3 p-5 pt-0 sm:p-6 sm:pt-0">{cashMovements.map((item) => <div key={item.id} className="flex flex-col justify-between gap-4 rounded-2xl border border-black/[0.07] bg-white p-4 sm:flex-row sm:items-center"><div className="flex items-center gap-3"><span className={cn('grid size-10 place-items-center rounded-xl', item.direction === 'IN' ? 'bg-success/10 text-success' : 'bg-danger/[0.08] text-danger')}>{item.direction === 'IN' ? <ArrowDownLeft className="size-5" /> : <ArrowUpRight className="size-5" />}</span><div><p className="font-semibold text-ink-950">{item.reason}</p><p className="mt-1 text-xs text-ink-500">{item.createdBy} · {item.timestamp}</p></div></div><div className="text-right"><span className={cn('text-xs font-bold', item.direction === 'IN' ? 'text-success' : 'text-danger')}>CASH {item.direction}</span><p className="number-ltr mt-1 text-right text-lg font-bold text-ink-950">{money.format(item.amount)} ج.م</p></div></div>)}</div></>}
    </Card></section>

    <section className="mt-5"><div className="mb-3"><h2 className="text-sm font-bold text-ink-950">مثال عرض سجل التصحيح</h2><p className="mt-1 text-xs text-ink-500">عرض تدقيقي قابل لإعادة الاستخدام فقط؛ لا توجد صلاحية تعديل للاستقبال.</p></div><FinancialAuditChange originalAmount={2_000} changedAmount={1_500} changedBy="أحمد — Owner" reason="تم إدخال مبلغ خاطئ" /></section>
  </div>
}
