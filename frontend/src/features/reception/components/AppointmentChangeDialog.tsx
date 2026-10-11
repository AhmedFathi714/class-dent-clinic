import { useEffect, useState } from 'react'
import { CalendarClock, X } from 'lucide-react'
import { Button } from '../../../shared/components/ui/Button'
import type { TodayAppointment } from '../data/mockTodayWorkspace'

export interface AppointmentChangePayload {
  mode: 'RESCHEDULE' | 'CANCEL'
  reason: string
  newDate?: string
  newTime?: string
}

interface Props {
  appointment: TodayAppointment | null
  mode: 'RESCHEDULE' | 'CANCEL'
  onClose: () => void
  onConfirm: (payload: AppointmentChangePayload) => void
}

export function AppointmentChangeDialog({ appointment, mode, onClose, onConfirm }: Props) {
  const [reason, setReason] = useState(mode === 'CANCEL' ? 'المريض اعتذر' : 'بناءً على طلب المريض')
  const [newDate, setNewDate] = useState('2026-10-12')
  const [newTime, setNewTime] = useState('16:00')

  useEffect(() => setReason(mode === 'CANCEL' ? 'المريض اعتذر' : 'بناءً على طلب المريض'), [appointment, mode])
  if (!appointment) return null

  return <div className="fixed inset-0 z-[75] grid place-items-center bg-ink-950/45 p-4" onMouseDown={onClose}><section role="dialog" aria-modal="true" aria-labelledby="change-title" onMouseDown={(event) => event.stopPropagation()} className="w-full max-w-md rounded-2xl bg-[#FCFAF5] p-6 shadow-2xl"><div className="flex items-start justify-between gap-4"><div><p className="text-xs font-semibold text-gold-500">{appointment.patientName} · {appointment.time}</p><h2 id="change-title" className="mt-1 text-lg font-bold text-ink-950">{mode === 'CANCEL' ? 'إلغاء الموعد' : 'إعادة جدولة الموعد'}</h2></div><button type="button" aria-label="إغلاق" onClick={onClose} className="focus-ring grid size-9 place-items-center rounded-lg hover:bg-black/5"><X className="size-5" /></button></div>{mode === 'RESCHEDULE' && <div className="mt-5 grid grid-cols-2 gap-3"><label className="text-xs font-semibold text-ink-600">التاريخ الجديد<input aria-label="التاريخ الجديد" type="date" value={newDate} onChange={(event) => setNewDate(event.target.value)} className="focus-ring mt-2 h-11 w-full rounded-xl border border-black/10 bg-white px-3" /></label><label className="text-xs font-semibold text-ink-600">الوقت الجديد<input aria-label="الوقت الجديد" type="time" value={newTime} onChange={(event) => setNewTime(event.target.value)} className="focus-ring mt-2 h-11 w-full rounded-xl border border-black/10 bg-white px-3" /></label></div>}<label className="mt-5 block text-sm font-semibold text-ink-700">سبب التغيير<select value={reason} onChange={(event) => setReason(event.target.value)} className="focus-ring mt-2 h-11 w-full rounded-xl border border-black/10 bg-white px-3 text-sm">{mode === 'CANCEL' ? <><option>المريض اعتذر</option><option>الطبيب غير متاح</option><option>أخرى</option></> : <><option>بناءً على طلب المريض</option><option>بناءً على طلب الطبيب</option><option>تعارض في الجدول</option></>}</select></label><div className="mt-6 flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>رجوع</Button><Button onClick={() => onConfirm({ mode, reason, newDate: mode === 'RESCHEDULE' ? newDate : undefined, newTime: mode === 'RESCHEDULE' ? newTime : undefined })} className={mode === 'CANCEL' ? 'bg-danger hover:bg-[#aa3e3e]' : ''} icon={<CalendarClock className="size-4" />}>تأكيد {mode === 'CANCEL' ? 'الإلغاء' : 'التعديل'}</Button></div></section></div>
}
