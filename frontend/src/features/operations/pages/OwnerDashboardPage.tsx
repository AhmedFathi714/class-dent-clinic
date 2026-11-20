import { useQuery } from '@tanstack/react-query'
import {
  AlertTriangle,
  CalendarCheck2,
  CircleCheckBig,
  Clock3,
  CreditCard,
  Stethoscope,
  UserX,
  ArrowLeft,
} from 'lucide-react'
import { Link } from 'react-router-dom'
import { Button } from '../../../shared/components/ui/Button'
import { Card } from '../../../shared/components/ui/Card'
import { AnimatedNumber } from '../../../shared/components/ui/AnimatedNumber'
import { useAuth } from '../../auth/hooks/useAuth'
import { journeyApi } from '../../journey/api/journeyApi'
import { personalizedGreeting } from '../../auth/model/greeting'

const transactionLabels: Record<string,string> = { PAYMENT:'تحصيل', PREPAYMENT:'دفعة مقدمة', CREDIT_APPLICATION:'استخدام رصيد مقدم', REFUND:'استرداد', CREDIT_REFUND:'استرداد رصيد مقدم', PAYMENT_REVERSAL:'عكس تحصيل', EXPENSE:'مصروف', CASH_MOVEMENT:'حركة خزنة' }
const paymentMethodLabels: Record<string,string> = { CASH:'نقدي', CARD:'بطاقة', INSTAPAY:'InstaPay', BANK_TRANSFER:'تحويل بنكي', ELECTRONIC_WALLET:'محفظة إلكترونية' }

export function OwnerDashboardPage() {
  const { accessToken, activeWorkspace, currentUser } = useAuth()
  const query = useQuery({
    queryKey: ['owner-today'],
    queryFn: () => journeyApi.ownerToday(accessToken!),
    enabled: Boolean(accessToken),
    refetchInterval: 8_000,
    refetchOnWindowFocus: true,
  })

  if (query.isLoading) {
    return <div className="page-container"><p className="text-sm text-ink-500">جاري تحميل ملخص العيادة…</p></div>
  }

  if (query.isError || !query.data) {
    return (
      <div className="page-container">
        <Card className="p-10 text-center">
          <h1 className="text-xl font-bold">تعذر تحميل لوحة الإدارة</h1>
          <p className="mt-2 text-sm text-ink-500">لم يتم عرض أي أرقام بديلة أو تجريبية.</p>
          <Button className="mt-5" variant="secondary" onClick={() => void query.refetch()}>إعادة المحاولة</Button>
        </Card>
      </div>
    )
  }

  const data = query.data
  const greeting = personalizedGreeting(currentUser?.name ?? 'مدير العيادة', activeWorkspace?.label ?? 'الإدارة')
  const businessDate = new Date(`${data.date}T12:00:00`).toLocaleDateString('ar-EG', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
  const clinic = [
    ['لم يصل', data.appointments.NOT_STARTED ?? 0, Clock3, 'NOT_STARTED'],
    ['وصل', data.appointments.ARRIVED ?? 0, CalendarCheck2, 'ARRIVED'],
    ['انتظار', data.appointments.WAITING ?? 0, Clock3, 'WAITING'],
    ['مع الطبيب', data.appointments.WITH_DOCTOR ?? 0, Stethoscope, 'WITH_DOCTOR'],
    ['جاهز للحساب', data.appointments.READY_FOR_CHECKOUT ?? 0, CreditCard, 'READY_FOR_CHECKOUT'],
    ['اكتمل', data.appointments.COMPLETED ?? 0, CircleCheckBig, 'COMPLETED'],
    ['ملغي', data.appointments.CANCELLED ?? 0, UserX, 'CANCELLED'],
    ['لم يحضر', data.appointments.NO_SHOW ?? 0, UserX, 'NO_SHOW'],
  ] as const
  const attention = [
    ['انتظار أكثر من 30 دقيقة', data.alerts.waitingTooLong, '/reception/appointments?date=today&state=WAITING'],
    ['جاهز للحساب', data.alerts.readyForCheckout, '/reception/appointments?date=today&state=READY_FOR_CHECKOUT'],
    ['عدم حضور يحتاج استعادة', data.alerts.noShowRecovery, '/call-center/followups?reason=no-show'],
    ['متابعات متأخرة', data.alerts.overdueFollowUps, '/call-center/followups?due=overdue'],
    ['طلبات مالية معلقة', data.alerts.pendingFinance, '/reception/accounts?tab=finance-requests'],
    ['فرق خزنة أو إغلاق', data.alerts.cashCloseIssues, '/reception/accounts'],
    ['تعارضات جدول الأطباء', data.alerts.doctorAvailabilityConflicts, '/doctors'],
  ].filter(([, value]) => Number(value) > 0) as Array<[string, number, string]>
  const bookingWindowSetupRequired = data.doctors.some((doctor) => doctor.availabilityStatus === 'SETUP_REQUIRED')

  return (
    <div className="page-container">
      <header className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <p className="text-sm font-bold text-gold-500">{greeting.workspace} · {currentUser?.branches[0]?.name ?? currentUser?.clinic.name}</p>
          <h1 className="mt-2 text-2xl font-bold sm:text-3xl">{greeting.headline}</h1>
          <p className="mt-2 text-sm text-ink-500">{businessDate} · نظرة تشغيلية مباشرة على يوم العيادة.</p>
        </div>
        <Link to="/reports"><Button variant="secondary" icon={<ArrowLeft className="size-4" />}>فتح التقارير</Button></Link>
      </header>

      {bookingWindowSetupRequired && <Card className="mt-6 border-amber-200 bg-amber-50 p-5" role="status"><div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center"><div><h2 className="font-bold text-amber-950">ساعات الحجز العامة غير مهيأة</h2><p className="mt-1 text-sm leading-6 text-amber-900">ملخص اليوم والحجوزات الحالية محفوظين وظاهرين، لكن الإتاحة والحجوزات الجديدة متوقفة لحد ما تضبط ساعات الحجز بدون افتراض ساعات بديلة.</p></div><Link to="/settings?tab=booking"><Button variant="secondary">ضبط ساعات الحجز</Button></Link></div></Card>}

      <section className="mt-6" aria-labelledby="owner-finance-title">
        <div className="flex items-end justify-between gap-3"><div><p className="text-xs font-bold text-gold-500">الملخص المالي اليوم</p><h2 id="owner-finance-title" className="mt-1 text-xl font-bold">المال أولًا</h2></div><Link className="text-sm font-bold text-gold-500" to="/reception/accounts">فتح الحسابات اليومية ←</Link></div>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Link to="/reception/accounts?tab=payments" className="rounded-card bg-ink-950 p-5 text-white shadow-soft"><p className="text-xs text-white/60">إجمالي المقبوضات اليوم</p><p className="number-ltr mt-3 text-right text-3xl font-bold text-gold-400">{data.finance.moneyReceived} <span className="text-sm">ج.م</span></p><p className="mt-2 text-[10px] leading-4 text-white/55">دفعات عادية + دفعات مقدمة، بدون إعادة احتساب استخدام الرصيد.</p></Link>
          <OwnerFinanceMetric label="مصروفات اليوم" value={data.finance.expenses} path="/reception/accounts?tab=expenses" />
          <OwnerFinanceMetric label="النقدية المتوقعة" value={data.finance.expectedPhysicalCash} path="/reception/accounts" />
        </div>
      </section>

      <section className="mt-6" aria-labelledby="owner-latest-transactions-title">
        <div className="flex items-end justify-between gap-3"><div><p className="text-xs font-bold text-gold-500">من السجل المالي الفعلي</p><h2 id="owner-latest-transactions-title" className="mt-1 text-xl font-bold">آخر خمس حركات مالية</h2></div><Link className="text-sm font-bold text-gold-500" to="/reception/accounts">كل الحركات ←</Link></div>
        <Card className="mt-3 overflow-hidden p-0">
          {data.latestTransactions.length ? <div className="divide-y divide-black/[0.06]">{data.latestTransactions.map(item => {
            const destination = item.patientId ? `/patients/${item.patientId}?tab=account` : `/reception/accounts?reference=${encodeURIComponent(item.reference)}`
            return <Link key={`${item.type}-${item.id}`} to={destination} className="focus-ring grid min-h-16 gap-2 p-4 transition hover:bg-gold-400/[0.06] sm:grid-cols-[1fr_auto] sm:items-center">
              <div><div className="flex flex-wrap items-center gap-2"><b>{transactionLabels[item.type] ?? item.type}</b><span className="number-ltr rounded-lg bg-black/[0.05] px-2 py-1 text-[10px] font-bold">{item.reference}</span></div><p className="mt-1 text-xs text-ink-500">{item.patientName ? `${item.patientName} · ${item.fileNumber ?? 'بدون رقم ملف'}` : item.payee ?? item.reason ?? 'حركة خزنة'} · {paymentMethodLabels[item.method ?? ''] ?? 'بدون وسيلة دفع'} · {new Date(item.occurredAt).toLocaleString('ar-EG',{timeZone:'Africa/Cairo',dateStyle:'medium',timeStyle:'short'})}</p></div>
              <div className="text-left"><b className="number-ltr text-right">{item.amount} ج.م</b><p className="mt-1 text-[10px] text-ink-500">{item.status === 'POSTED' ? 'مُسجلة' : item.status === 'REVERSED' ? 'معكوسة' : item.status}</p></div>
            </Link>
          })}</div> : <p className="p-8 text-center text-sm text-ink-500">لا توجد حركات مالية مسجلة ضمن الفروع المصرح بها.</p>}
        </Card>
      </section>

      <section className="mt-6 rounded-card border border-black/[0.06] bg-cream-50 p-5" aria-labelledby="owner-attention-title">
        <div className="flex items-center justify-between gap-3"><div><p className="text-xs font-bold text-amber-700">الأولوية الآن</p><h2 id="owner-attention-title" className="mt-1 text-xl font-bold">محتاج انتباهك</h2></div><AlertTriangle className="size-5 text-amber-600" /></div>
        {attention.length ? <div className="mt-4 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">{attention.map(([label,value,path],index)=><Link key={label} to={path} className={`flex min-h-12 items-center justify-between rounded-xl border px-3 py-2 text-sm transition hover:-translate-y-0.5 ${index%3===0?'border-amber-200 bg-amber-50':index%3===1?'border-red-100 bg-red-50/70':'border-blue-100 bg-blue-50/70'}`}><span>{label}</span><b className="number-ltr text-right"><AnimatedNumber value={value}/></b></Link>)}</div>:<p className="mt-4 rounded-xl bg-success/[0.06] p-4 text-sm text-success">التشغيل مستقر حاليًا، ولا توجد عناصر عاجلة.</p>}
      </section>

      <section className="mt-6">
        <h2 className="section-title">العيادة اليوم</h2>
        <Card className="mt-3 overflow-x-auto p-0">
          <div className="flex min-w-max divide-x divide-x-reverse divide-black/[0.06]">
          {clinic.map(([label, value, Icon, state]) => (
            <Link className="flex min-w-28 flex-1 items-center gap-3 px-4 py-3 transition hover:bg-gold-400/[0.06]" key={state} to={`/reception/appointments?date=today&state=${state}`}>
              <Icon className="size-4 text-gold-500" /><span><b className="block text-lg"><AnimatedNumber value={value}/></b><span className="text-[11px] text-ink-500">{label}</span></span>
            </Link>
          ))}
          </div>
        </Card>
      </section>

      <section className="mt-6">
        <h2 className="section-title">الأطباء اليوم</h2>
        <Card className="mt-3 overflow-x-auto p-0"><table className="w-full min-w-[820px] text-sm"><thead className="bg-black/[0.035] text-ink-500"><tr>{['الطبيب','جدول اليوم','الحجوزات','في الانتظار','مع الطبيب','الحالة الحالية','المكتمل',''].map(label=><th key={label} className="p-3 text-right font-semibold">{label}</th>)}</tr></thead><tbody>{data.doctors.map(doctor=><tr key={doctor.id} className="border-t border-black/[0.06]"><td className="p-3"><Link to={`/doctors/${doctor.id}/today`} className="focus-ring inline-flex rounded-lg font-bold text-gold-700 underline decoration-gold-400/50 underline-offset-4">{doctor.name}</Link><p className="mt-1 text-xs text-ink-500">{doctor.specialty||'طبيب أسنان'}</p></td><td className="p-3">{doctor.availabilityStatus==='SCHEDULED'?doctor.scheduleIntervals.map(interval=>`${new Date(interval.start).toLocaleTimeString('ar-EG',{timeZone:'Africa/Cairo',hour:'2-digit',minute:'2-digit'})}–${new Date(interval.end).toLocaleTimeString('ar-EG',{timeZone:'Africa/Cairo',hour:'2-digit',minute:'2-digit'})}`).join(' · '):doctor.availabilityStatus==='UNAVAILABLE'?'غير متاح اليوم':doctor.availabilityStatus==='SETUP_REQUIRED'?'ساعات الحجز غير مهيأة':'غير مجدول اليوم'}</td><td className="p-3 font-bold">{doctor.appointmentsCount}</td><td className="p-3">{doctor.waitingCount}</td><td className="p-3">{doctor.withDoctorCount}</td><td className="p-3 font-bold">{doctor.withPatient?'مع مريض الآن':doctor.waitingCount?'لديه مرضى انتظار':doctor.appointmentsCount?'لديه مواعيد قادمة':'لا توجد زيارة جارية'}</td><td className="p-3 text-success">{doctor.completedCount}</td><td className="p-3"><Link to={`/reports?doctorId=${doctor.id}`} className="focus-ring inline-flex min-h-10 items-center rounded-lg px-2 text-xs font-bold text-gold-700 hover:bg-gold-50">عرض تقرير الطبيب</Link></td></tr>)}</tbody></table></Card>
      </section>

    </div>
  )
}

function OwnerFinanceMetric({label,value,path,hint}:{label:string;value:string|null;path:string;hint?:string}){return <Link to={path} className="rounded-card border border-black/[0.06] bg-cream-50 p-5 shadow-soft transition hover:-translate-y-0.5 hover:border-gold-400/50"><p className="text-xs text-ink-500">{label}</p><p className="number-ltr mt-3 text-right text-2xl font-bold text-ink-950">{value??'—'}{value!==null?<span className="mr-1 text-sm text-ink-500">ج.م</span>:''}</p>{hint&&<p className="mt-2 text-[10px] leading-4 text-ink-500">{hint}</p>}</Link>}
