import { CalendarClock, CheckCircle2, CircleDollarSign } from 'lucide-react'
import { Card } from '../../../shared/components/ui/Card'
import type { OrdinaryTreatmentAgreement } from '../../journey/api/journeyApi'

const money = (value: string) => `${Number(value).toLocaleString('ar-EG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ج.م`
const triggerLabel = (value: OrdinaryTreatmentAgreement['terms'][number]['triggerType']) => ({
  UPFRONT: 'قبل بدء العلاج',
  FIXED_DATE: 'في تاريخ متفق عليه',
  PLAN_ITEM_COMPLETION: 'عند اكتمال بند العلاج',
})[value]

export function OrdinaryTreatmentAgreements({ agreements, unappliedCredit }: { agreements: OrdinaryTreatmentAgreement[]; unappliedCredit: string }) {
  if (!agreements.length) return null
  return <Card className="mt-5 overflow-hidden">
    <div className="border-b border-black/[0.06] p-4 sm:p-5">
      <p className="text-xs font-bold text-gold-600">اتفاقات العلاج العادي المعتمدة</p>
      <h2 className="mt-1 text-lg font-bold">السعر المتفق عليه وما تم سداده وما يستحق لاحقًا</h2>
      <p className="mt-1 text-xs text-ink-500">المتبقي من الاتفاق يشمل المبالغ الحالية والمستقبلية؛ المطلوب تحصيله الآن يعرض الاستحقاقات المعترف بها فقط.</p>
    </div>
    <div className="space-y-4 p-3 sm:p-5">
      {agreements.map((agreement) => <section key={agreement.id} className="rounded-2xl border border-black/[0.07] bg-white p-4" aria-label={`اتفاق علاج ${agreement.treatmentName}`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div><h3 className="font-bold">{agreement.treatmentName}</h3><p className="mt-1 text-xs text-ink-500">{agreement.serviceName} · خطة العلاج v{agreement.treatmentPlanVersion} · {agreement.branchName}</p></div>
          <span className="rounded-full bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-700"><CheckCircle2 className="ml-1 inline size-3.5"/>اتفاق مالي معتمد</span>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-2 lg:grid-cols-5">
          <Metric label="إجمالي السعر المتفق عليه" value={agreement.agreedTotal}/>
          <Metric label="صافي المسدد على الاتفاق" value={agreement.netSettled}/>
          <Metric label="المتبقي من الاتفاق" value={agreement.agreementRemaining} emphasized/>
          <Metric label="المطلوب تحصيله الآن" value={agreement.currentlyCollectible}/>
          <Metric label="شروط مستقبلية لم تستحق" value={agreement.futureTerms}/>
        </div>
        <div className="mt-4 overflow-hidden rounded-xl border border-black/[0.06]">
          <div className="bg-black/[0.025] px-3 py-2 text-xs font-bold">تفصيل شروط السداد</div>
          <div className="divide-y divide-black/[0.06]">{agreement.terms.map((term) => {
            const settled = term.status === 'DUE' && Number(term.charge?.remaining ?? 0) === 0
            const status = term.status === 'PLANNED' ? 'لم يستحق بعد' : settled ? 'تمت التسوية' : 'مستحق وغير مسدد'
            return <div key={term.id} className="grid gap-2 p-3 text-sm sm:grid-cols-[1fr_auto] sm:items-center">
              <div><b>{term.sequence}. {term.label}</b><p className="mt-1 text-xs text-ink-500"><CalendarClock className="ml-1 inline size-3.5"/>{triggerLabel(term.triggerType)}{term.dueDate ? ` · ${term.dueDate}` : ''}</p></div>
              <div className="text-right sm:text-left"><b>{money(term.amount)}</b><p className={`mt-1 text-xs font-bold ${settled ? 'text-success' : term.status === 'DUE' ? 'text-warning' : 'text-ink-500'}`}>{status}{term.charge ? ` · المتبقي الآن ${money(term.charge.remaining)}` : ''}</p></div>
            </div>
          })}</div>
        </div>
        <p className="mt-3 text-xs text-ink-500">سجل القبول: {agreement.acceptedByName} · {new Date(agreement.acceptedAt).toLocaleString('ar-EG', { timeZone: 'Africa/Cairo', dateStyle: 'medium', timeStyle: 'short' })}</p>
      </section>)}
      <div className="flex items-start gap-2 rounded-xl bg-gold-50 p-3 text-xs text-gold-800"><CircleDollarSign className="mt-0.5 size-4 shrink-0"/><p><b>الرصيد المقدم غير المطبق: {money(unappliedCredit)}</b><br/>الرصيد المقدم لا يُحسب ضمن صافي المسدد على أي اتفاق إلا بعد تطبيقه فعليًا على Charge محددة.</p></div>
    </div>
  </Card>
}

function Metric({ label, value, emphasized = false }: { label: string; value: string; emphasized?: boolean }) {
  return <div className={`rounded-xl p-3 ${emphasized ? 'bg-ink-950 text-white' : 'bg-black/[0.025]'}`}><p className={`text-[11px] ${emphasized ? 'text-white/65' : 'text-ink-500'}`}>{label}</p><b className={`mt-2 block text-lg ${emphasized ? 'text-gold-400' : ''}`}>{money(value)}</b></div>
}
