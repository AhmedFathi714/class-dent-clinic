import { useEffect, useMemo, useState } from 'react'
import { CalendarPlus, CheckCircle2, CreditCard, ReceiptText, X } from 'lucide-react'
import { Button } from '../../../shared/components/ui/Button'
import type { TodayAppointment } from '../data/mockTodayWorkspace'

export type PaymentMethod = 'Cash' | 'Card' | 'InstaPay' | 'Bank Transfer'

export interface CheckoutPayload {
  paymentMethod: PaymentMethod
  bookFollowUp: boolean
  followUpDate: string
  duration: string
  preferredDoctor: string
}

interface CheckoutDialogProps {
  appointment: TodayAppointment | null
  onClose: () => void
  onComplete: (payload: CheckoutPayload) => void
}

const money = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })

export function CheckoutDialog({ appointment, onClose, onComplete }: CheckoutDialogProps) {
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('Cash')
  const [bookFollowUp, setBookFollowUp] = useState(true)
  const [followUpDate, setFollowUpDate] = useState('2026-10-24')
  const [duration, setDuration] = useState('45 دقيقة')
  const [preferredDoctor, setPreferredDoctor] = useState('د. مريم خالد')

  useEffect(() => {
    if (!appointment) return
    setPaymentMethod('Cash')
    setBookFollowUp(true)
    setFollowUpDate('2026-10-24')
    setDuration('45 دقيقة')
    setPreferredDoctor(appointment.doctorName)
  }, [appointment])

  useEffect(() => {
    if (!appointment) return
    const closeOnEscape = (event: KeyboardEvent) => event.key === 'Escape' && onClose()
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [appointment, onClose])

  const totalDue = useMemo(() => appointment ? appointment.financial.dueToday + appointment.financial.previousBalance : 0, [appointment])
  if (!appointment) return null

  return <div className="fixed inset-0 z-[75] grid place-items-center bg-ink-950/45 p-4" onMouseDown={onClose}>
    <section role="dialog" aria-modal="true" aria-labelledby="checkout-title" onMouseDown={(event) => event.stopPropagation()} className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-[#FCFAF5] shadow-2xl">
      <header className="flex items-start justify-between gap-4 border-b border-black/[0.07] p-5 sm:p-6"><div><p className="text-xs font-semibold text-gold-500">جاهز للاستقبال</p><h2 id="checkout-title" className="mt-1 text-xl font-bold text-ink-950">إنهاء زيارة {appointment.patientName}</h2><p className="number-ltr mt-1 text-right text-xs text-ink-500">{appointment.fileNumber}</p></div><button type="button" aria-label="إغلاق إنهاء الزيارة" onClick={onClose} className="focus-ring grid size-9 place-items-center rounded-lg text-ink-500 hover:bg-black/5"><X className="size-5" /></button></header>

      <div className="p-5 sm:p-6">
        <section><h3 className="flex items-center gap-2 text-sm font-bold text-ink-950"><ReceiptText className="size-4 text-gold-500" />المبلغ المطلوب</h3><div className="mt-3 grid grid-cols-3 gap-px overflow-hidden rounded-2xl border border-black/[0.07] bg-black/[0.07]">{[['المطلوب اليوم', appointment.financial.dueToday], ['رصيد سابق', appointment.financial.previousBalance], ['الإجمالي المستحق', totalDue]].map(([label, value], index) => <div key={label} className={index === 2 ? 'bg-ink-950 p-4 text-white' : 'bg-white p-4'}><p className={`text-xs ${index === 2 ? 'text-white/60' : 'text-ink-500'}`}>{label}</p><p className={`number-ltr mt-2 text-right text-xl font-bold ${index === 2 ? 'text-gold-400' : 'text-ink-950'}`}>{money.format(Number(value))} <span className="font-arabic text-[10px]">ج.م</span></p></div>)}</div></section>

        <section className="mt-6"><h3 className="flex items-center gap-2 text-sm font-bold text-ink-950"><CreditCard className="size-4 text-gold-500" />طريقة الدفع</h3><div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">{(['Cash', 'Card', 'InstaPay', 'Bank Transfer'] as PaymentMethod[]).map((method) => <button key={method} type="button" onClick={() => setPaymentMethod(method)} className={`focus-ring rounded-xl border px-3 py-3 text-xs font-semibold ${paymentMethod === method ? 'border-ink-950 bg-ink-950 text-white' : 'border-black/10 bg-white text-ink-700'}`}>{method}</button>)}</div></section>

        <section className="mt-6 rounded-2xl border border-gold-400/25 bg-gold-400/[0.06] p-4"><label className="flex cursor-pointer items-center gap-3 text-sm font-bold text-ink-950"><input type="checkbox" checked={bookFollowUp} onChange={(event) => setBookFollowUp(event.target.checked)} className="size-4 accent-[#C9A45C]" /><CalendarPlus className="size-4 text-gold-500" />حجز الموعد القادم الآن</label>{bookFollowUp && <div className="mt-4 grid gap-3 border-t border-gold-400/20 pt-4 sm:grid-cols-3"><label className="text-xs font-semibold text-ink-600">التاريخ<input aria-label="تاريخ المتابعة" type="date" value={followUpDate} onChange={(event) => setFollowUpDate(event.target.value)} className="focus-ring mt-2 h-10 w-full rounded-lg border border-black/10 bg-white px-3" /></label><label className="text-xs font-semibold text-ink-600">المدة<select aria-label="مدة الموعد" value={duration} onChange={(event) => setDuration(event.target.value)} className="focus-ring mt-2 h-10 w-full rounded-lg border border-black/10 bg-white px-3"><option>30 دقيقة</option><option>45 دقيقة</option><option>60 دقيقة</option></select></label><label className="text-xs font-semibold text-ink-600">الطبيب<select aria-label="الطبيب المفضل" value={preferredDoctor} onChange={(event) => setPreferredDoctor(event.target.value)} className="focus-ring mt-2 h-10 w-full rounded-lg border border-black/10 bg-white px-3"><option>د. أحمد فتحي</option><option>د. مريم خالد</option><option>د. سيف عمر</option></select></label></div>}</section>

        <section className="mt-5"><h3 className="text-sm font-bold text-ink-950">تعليمات الاستقبال من الدكتور</h3><ul className="mt-3 space-y-2 rounded-xl border border-black/[0.07] bg-white p-4">{(appointment.receptionInstructions ?? ['تحصيل المبلغ المستحق', 'حجز متابعة بعد أسبوعين']).map((instruction) => <li key={instruction} className="flex items-start gap-2 text-sm text-ink-700"><span className="mt-2 size-1.5 shrink-0 rounded-full bg-gold-500" />{instruction}</li>)}</ul></section>
      </div>

      <footer className="flex flex-col-reverse gap-2 border-t border-black/[0.07] bg-white p-4 sm:flex-row sm:justify-end sm:p-5"><Button variant="ghost" onClick={onClose}>رجوع</Button><Button onClick={() => onComplete({ paymentMethod, bookFollowUp, followUpDate, duration, preferredDoctor })} icon={<CheckCircle2 className="size-4" />}>تحصيل وإكمال الزيارة</Button></footer>
    </section>
  </div>
}
