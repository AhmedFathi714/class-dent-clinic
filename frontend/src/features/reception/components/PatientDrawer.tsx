import { useEffect } from 'react'
import { Banknote, CalendarDays, Clock3, CreditCard, FileText, ListChecks, Phone, ReceiptText, UserCheck, UserRound, UserX, X } from 'lucide-react'
import { Button } from '../../../shared/components/ui/Button'
import type { TodayAppointment } from '../data/mockTodayWorkspace'
import { FinancialStatusBadge } from './FinancialStatusBadge'

const moneyFormatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })
const statusLabels = {
  SCHEDULED: 'مجدول', CONFIRMED: 'مؤكد', ARRIVED: 'وصل', WAITING: 'في الانتظار',
  WITH_DOCTOR: 'مع الطبيب', READY_FOR_CHECKOUT: 'جاهز للاستقبال',
  COMPLETED: 'مكتمل', CANCELLED: 'ملغي', NO_SHOW: 'لم يحضر',
}

interface PatientDrawerProps {
  appointment: TodayAppointment | null
  onClose: () => void
  onCheckIn: (appointment: TodayAppointment) => void
  onCollect: (appointment: TodayAppointment) => void
  onReschedule: (appointment: TodayAppointment) => void
  onNoShow: (appointment: TodayAppointment) => void
}

function Detail({ label, value }: { label: string; value: string }) {
  return <div><p className="text-xs text-ink-500">{label}</p><p className="mt-1 text-sm font-semibold leading-6 text-ink-950">{value}</p></div>
}

export function PatientDrawer({ appointment, onClose, onCheckIn, onCollect, onReschedule, onNoShow }: PatientDrawerProps) {
  useEffect(() => {
    if (!appointment) return
    const closeOnEscape = (event: KeyboardEvent) => event.key === 'Escape' && onClose()
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [appointment, onClose])

  if (!appointment) return null
  const { financial, recentActivity } = appointment

  return (
    <div className="fixed inset-0 z-[60] bg-ink-950/35" role="presentation" onMouseDown={onClose}>
      <aside role="dialog" aria-modal="true" aria-labelledby="patient-drawer-title" className="absolute inset-y-0 right-0 flex w-full max-w-xl flex-col bg-[#FCFAF5] shadow-2xl" onMouseDown={(event) => event.stopPropagation()}>
        <header className="border-b border-black/[0.07] bg-ink-950 px-5 py-5 text-white sm:px-6">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3"><span className="grid size-12 place-items-center rounded-xl bg-gold-400 text-ink-950"><UserRound className="size-6" /></span><div><div className="flex flex-wrap items-center gap-2"><h2 id="patient-drawer-title" className="text-xl font-bold">{appointment.patientName}</h2><span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-semibold text-gold-400">{statusLabels[appointment.status]}</span>{appointment.isFirstVisit && <span className="rounded-full bg-gold-400 px-2 py-0.5 text-[10px] font-bold text-ink-950">أول زيارة</span>}</div><p className="number-ltr mt-1 text-right text-xs text-white/60">{appointment.fileNumber}</p></div></div>
            <button type="button" aria-label="إغلاق بيانات المريض" onClick={onClose} className="focus-ring grid size-10 place-items-center rounded-xl bg-white/10 text-white hover:bg-white/15"><X className="size-5" /></button>
          </div>
          <a href={`tel:${appointment.phone.replace(/\s/g, '')}`} className="mt-4 inline-flex items-center gap-2 text-sm text-white/80 hover:text-gold-400"><Phone className="size-4" /><span className="number-ltr" dir="ltr">{appointment.phone}</span></a>
        </header>

        <div className="scrollbar-subtle flex-1 overflow-y-auto p-5 sm:p-6">
          <section>
            <h3 className="flex items-center gap-2 text-sm font-bold text-ink-950"><CalendarDays className="size-4 text-gold-500" />موعد النهارده</h3>
            <div className="mt-3 grid grid-cols-2 gap-4 rounded-2xl border border-black/[0.07] bg-white p-4">
              <Detail label="الوقت" value={appointment.time} /><Detail label="الدكتور" value={appointment.doctorName} /><Detail label="نوع الزيارة" value={appointment.visitType} /><Detail label="الحالة الحالية" value={statusLabels[appointment.status]} />
            </div>
          </section>

          <section className="mt-6">
            <div className="flex items-center justify-between gap-3"><h3 className="flex items-center gap-2 text-sm font-bold text-ink-950"><Banknote className="size-4 text-gold-500" />الفلوس</h3><FinancialStatusBadge financial={financial} /></div>
            <div className="mt-3 grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-black/[0.07] bg-black/[0.07]">
              {[
                ['إجمالي المطلوب', financial.totalDue], ['المدفوع', financial.totalPaid], ['المتبقي', financial.remaining], ['المطلوب اليوم', financial.dueToday],
              ].map(([label, value]) => <div key={label} className="bg-white p-4"><p className="text-xs text-ink-500">{label}</p><p className="number-ltr mt-1 text-right text-lg font-bold text-ink-950">{moneyFormatter.format(Number(value))} <span className="font-arabic text-[10px]">ج.م</span></p></div>)}
            </div>
            <div className="mt-3 rounded-xl bg-gold-400/[0.08] p-3.5"><p className="text-xs text-ink-500">آخر دفعة</p><p className="mt-1 text-sm font-semibold text-ink-950">{financial.lastPayment ? `${moneyFormatter.format(financial.lastPayment.amount)} ج.م · ${financial.lastPayment.method} · ${financial.lastPayment.date}` : 'لا توجد دفعات سابقة'}</p></div>
          </section>

          <section className="mt-6">
            <h3 className="flex items-center gap-2 text-sm font-bold text-ink-950"><FileText className="size-4 text-gold-500" />ملخص تاريخ المريض</h3>
            <div className="mt-3 divide-y divide-black/[0.06] rounded-2xl border border-black/[0.07] bg-white px-4">
              <div className="grid grid-cols-[105px_1fr] gap-3 py-3"><span className="text-xs text-ink-500">أول زيارة</span><span className="text-sm font-medium text-ink-800">{appointment.firstVisitDate ?? 'غير متاح'}</span></div>
              <div className="grid grid-cols-[105px_1fr] gap-3 py-3"><span className="text-xs text-ink-500">عدد الزيارات</span><span className="number-ltr text-right text-sm font-bold text-ink-800">{appointment.visitCount ?? 1}</span></div>
              <div className="grid grid-cols-[105px_1fr] gap-3 py-3"><span className="text-xs text-ink-500">آخر زيارة</span><span className="text-sm font-medium text-ink-800">{recentActivity.lastVisit}</span></div>
              <div className="grid grid-cols-[105px_1fr] gap-3 py-3"><span className="text-xs text-ink-500">الموعد القادم</span><span className="text-sm font-medium text-ink-800">{appointment.nextAppointment ?? 'لا يوجد موعد قادم'}</span></div>
            </div>
          </section>

          <section className="mt-6">
            <h3 className="flex items-center gap-2 text-sm font-bold text-ink-950"><ListChecks className="size-4 text-gold-500" />تعليمات الاستقبال من الدكتور</h3>
            <div className="mt-3 rounded-2xl border border-gold-400/25 bg-gold-400/[0.07] p-4"><ul className="space-y-2.5">{(appointment.receptionInstructions ?? ['تحصيل المبلغ المتبقي قبل المغادرة', 'حجز متابعة بعد أسبوعين', 'مدة الموعد القادم 45 دقيقة']).map((instruction) => <li key={instruction} className="flex items-start gap-2 text-sm font-semibold text-ink-800"><span className="mt-2 size-1.5 shrink-0 rounded-full bg-gold-500" />{instruction}</li>)}</ul><p className="mt-3 border-t border-gold-400/20 pt-3 text-[11px] text-ink-500">تعليمات إدارية شاركها الطبيب عمدًا مع فريق الاستقبال.</p></div>
          </section>

          <section className="mt-6">
            <h3 className="flex items-center gap-2 text-sm font-bold text-ink-950"><Clock3 className="size-4 text-gold-500" />حركة اليوم</h3>
            <div className="mt-3 space-y-3 border-r border-gold-400/35 pr-4">{(appointment.administrativeTimeline ?? [
              { time: 'اليوم، 09:48 ص', title: 'تسجيل دفعة', detail: 'تم التسجيل بواسطة سارة محمد' },
              { time: 'اليوم، 09:02 ص', title: 'Check-in', detail: 'تم تسجيل الوصول من الاستقبال' },
              { time: 'أمس، 04:30 م', title: 'تأكيد الموعد', detail: 'تم التأكيد هاتفيًا' },
            ]).map((event) => <div key={`${event.time}-${event.title}`} className="relative rounded-xl border border-black/[0.06] bg-white p-3 before:absolute before:-right-[21px] before:top-4 before:size-2.5 before:rounded-full before:border-2 before:border-[#FCFAF5] before:bg-gold-400"><p className="text-sm font-semibold text-ink-900">{event.title}</p><p className="mt-1 text-xs text-ink-500">{event.detail}</p><p className="number-ltr mt-1 text-right text-[10px] text-ink-400">{event.time}</p></div>)}</div>
          </section>

          <section className="mt-6">
            <h3 className="flex items-center gap-2 text-sm font-bold text-ink-950"><FileText className="size-4 text-gold-500" />السجل الإداري</h3>
            <div className="mt-3 divide-y divide-black/[0.06] rounded-2xl border border-black/[0.07] bg-white px-4"><div className="py-3"><p className="text-xs text-ink-500">آخر تعديل موعد</p><p className="mt-1 text-sm font-medium text-ink-800">{recentActivity.lastAppointment}</p></div><div className="py-3"><p className="text-xs text-ink-500">آخر دفعة</p><p className="mt-1 text-sm font-medium text-ink-800">{recentActivity.lastPayment}</p></div><div className="py-3"><p className="text-xs text-ink-500">ملاحظة الاستقبال</p><p className="mt-1 text-sm font-medium leading-6 text-ink-800">{recentActivity.lastAdminNote}</p></div></div>
          </section>
        </div>

        <footer className="border-t border-black/[0.07] bg-white p-4 sm:p-5">
          <div className="grid grid-cols-2 gap-2">
            <Button onClick={() => onCheckIn(appointment)} icon={<UserCheck className="size-4" />}>تسجيل الوصول</Button>
            <Button variant="gold" onClick={() => onCollect(appointment)} icon={<CreditCard className="size-4" />} disabled={financial.remaining === 0}>{appointment.status === 'READY_FOR_CHECKOUT' ? 'إنهاء الزيارة' : 'تحصيل'}</Button>
            <Button variant="secondary" onClick={() => onReschedule(appointment)} icon={<Clock3 className="size-4" />}>تعديل الموعد</Button>
            <Button variant="ghost" onClick={() => onNoShow(appointment)} className="text-danger hover:bg-danger/[0.07]" icon={<UserX className="size-4" />}>لم يحضر</Button>
          </div>
          <p className="mt-3 flex items-center justify-center gap-1.5 text-[11px] text-ink-400"><ReceiptText className="size-3" />بيانات استقبال وإدارة فقط — لا تظهر أي تفاصيل طبية.</p>
        </footer>
      </aside>
    </div>
  )
}
