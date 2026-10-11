import { useEffect } from 'react'
import { CalendarDays, Clock3, Plus, Stethoscope, X } from 'lucide-react'
import { Button } from '../../../shared/components/ui/Button'
import type { doctorLoads } from '../data/mockTodayWorkspace'

type DoctorLoad = (typeof doctorLoads)[number]

interface Props {
  doctor: DoctorLoad | null
  onClose: () => void
  onBook: (doctor: DoctorLoad, time: string) => void
}

export function DoctorScheduleDrawer({ doctor, onClose, onBook }: Props) {
  useEffect(() => {
    if (!doctor) return
    const closeOnEscape = (event: KeyboardEvent) => event.key === 'Escape' && onClose()
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [doctor, onClose])

  if (!doctor) return null

  return <div className="fixed inset-0 z-[65] bg-ink-950/35" onMouseDown={onClose}><aside role="dialog" aria-modal="true" aria-labelledby="doctor-schedule-title" onMouseDown={(event) => event.stopPropagation()} className="absolute inset-y-0 right-0 flex w-full max-w-lg flex-col bg-[#FCFAF5] shadow-2xl"><header className="border-b border-black/[0.07] bg-ink-950 p-5 text-white sm:p-6"><div className="flex items-start justify-between gap-4"><div className="flex items-center gap-3"><span className="grid size-12 place-items-center rounded-xl bg-gold-400 text-ink-950"><Stethoscope className="size-6" /></span><div><h2 id="doctor-schedule-title" className="text-xl font-bold">{doctor.name}</h2><p className="mt-1 text-xs text-white/55">{doctor.specialty} · جدول اليوم فقط</p></div></div><button type="button" aria-label="إغلاق جدول الطبيب" onClick={onClose} className="focus-ring grid size-9 place-items-center rounded-lg bg-white/10"><X className="size-5" /></button></div></header><div className="flex-1 overflow-y-auto p-5 sm:p-6"><div className="mb-4 flex items-center justify-between gap-3"><div><h3 className="flex items-center gap-2 text-sm font-bold text-ink-950"><CalendarDays className="size-4 text-gold-500" />مواعيد اليوم</h3><p className="mt-1 text-xs text-ink-500">يمكن الحجز في الفترات المتاحة دون تعديل جدول العمل.</p></div><span className="number-ltr rounded-lg bg-ink-950/[0.05] px-2.5 py-1.5 text-xs font-bold">{doctor.total} مواعيد</span></div><div className="space-y-2">{doctor.schedule.map((slot) => { const available = !slot.patient; return <div key={slot.time} className={`flex items-center justify-between gap-3 rounded-xl border p-3.5 ${available ? 'border-gold-400/30 bg-gold-400/[0.06]' : 'border-black/[0.07] bg-white'}`}><div className="flex items-center gap-3"><span className={`grid size-9 place-items-center rounded-lg ${available ? 'bg-gold-400 text-ink-950' : 'bg-ink-950/[0.05] text-ink-600'}`}><Clock3 className="size-4" /></span><div><p className="number-ltr text-right text-sm font-bold text-ink-950">{slot.time}</p><p className={`mt-0.5 text-xs ${available ? 'font-semibold text-gold-500' : 'text-ink-500'}`}>{slot.patient ?? 'موعد متاح'}</p></div></div>{available ? <Button size="sm" variant="gold" onClick={() => onBook(doctor, slot.time)} icon={<Plus className="size-3.5" />}>حجز موعد</Button> : <span className="rounded-full bg-ink-950/[0.05] px-2.5 py-1 text-[11px] font-semibold text-ink-600">{slot.status}</span>}</div> })}</div></div><footer className="border-t border-black/[0.07] bg-white p-4 text-center text-xs text-ink-500">تعديل جدول عمل الطبيب الأسبوعي غير متاح للاستقبال.</footer></aside></div>
}
