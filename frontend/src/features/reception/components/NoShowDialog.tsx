import { useEffect, useState } from 'react'
import { CalendarClock, PhoneForwarded, UserX, X } from 'lucide-react'
import { Button } from '../../../shared/components/ui/Button'
import type { TodayAppointment } from '../data/mockTodayWorkspace'

export interface NoShowPayload {
  reason: string
  sendToFollowUp: boolean
  followUpDate: string
  notes: string
}

interface NoShowDialogProps {
  appointment: TodayAppointment | null
  onClose: () => void
  onConfirm: (payload: NoShowPayload) => void
}

export function NoShowDialog({ appointment, onClose, onConfirm }: NoShowDialogProps) {
  const [reason, setReason] = useState('لم يرد')
  const [sendToFollowUp, setSendToFollowUp] = useState(false)
  const [followUpOption, setFollowUpOption] = useState('غدًا')
  const [customDate, setCustomDate] = useState('')
  const [notes, setNotes] = useState('')

  useEffect(() => {
    if (!appointment) return
    setReason('لم يرد')
    setSendToFollowUp(false)
    setFollowUpOption('غدًا')
    setCustomDate('')
    setNotes('')
  }, [appointment])

  useEffect(() => {
    if (!appointment) return
    const closeOnEscape = (event: KeyboardEvent) => event.key === 'Escape' && onClose()
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [appointment, onClose])

  if (!appointment) return null

  const followUpDate = followUpOption === 'تاريخ مخصص' ? customDate : followUpOption

  return (
    <div className="fixed inset-0 z-[70] grid place-items-center bg-ink-950/45 p-4" role="presentation" onMouseDown={onClose}>
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="no-show-title"
        className="w-full max-w-lg rounded-2xl border border-white/50 bg-[#FCFAF5] p-5 shadow-2xl sm:p-6"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-danger/10 text-danger"><UserX className="size-5" /></span>
            <div><h2 id="no-show-title" className="text-lg font-bold text-ink-950">تسجيل عدم الحضور</h2><p className="mt-1 text-sm text-ink-500">{appointment.patientName} · {appointment.time}</p></div>
          </div>
          <button type="button" aria-label="إغلاق" onClick={onClose} className="focus-ring grid size-9 place-items-center rounded-lg text-ink-500 hover:bg-black/5"><X className="size-5" /></button>
        </div>

        <div className="mt-6 space-y-5">
          <label className="block text-sm font-semibold text-ink-700">سبب عدم الحضور
            <select value={reason} onChange={(event) => setReason(event.target.value)} className="focus-ring mt-2 h-11 w-full rounded-xl border border-black/10 bg-white px-3.5 text-sm text-ink-950">
              <option>لم يرد</option><option>اعتذر</option><option>لم يحضر بدون تواصل</option><option>أخرى</option>
            </select>
          </label>

          <div className="rounded-xl border border-gold-400/25 bg-gold-400/[0.07] p-4">
            <label className="flex cursor-pointer items-start gap-3 text-sm font-semibold text-ink-950">
              <input type="checkbox" checked={sendToFollowUp} onChange={(event) => setSendToFollowUp(event.target.checked)} className="mt-0.5 size-4 accent-[#C9A45C]" />
              <span><span className="flex items-center gap-2"><PhoneForwarded className="size-4 text-gold-500" />إرسال متابعة للكول سنتر</span><span className="mt-1 block text-xs font-normal text-ink-500">اختياري — لن تُنشأ متابعة إلا عند التفعيل.</span></span>
            </label>
            {sendToFollowUp && (
              <div className="mt-4 border-t border-gold-400/20 pt-4">
                <p className="mb-2 flex items-center gap-2 text-xs font-semibold text-ink-700"><CalendarClock className="size-4" />تاريخ المتابعة</p>
                <div className="flex flex-wrap gap-2">
                  {['اليوم', 'غدًا', 'تاريخ مخصص'].map((option) => <button key={option} type="button" onClick={() => setFollowUpOption(option)} className={`focus-ring rounded-lg px-3 py-2 text-xs font-semibold ${followUpOption === option ? 'bg-ink-950 text-white' : 'border border-black/10 bg-white text-ink-600'}`}>{option}</button>)}
                </div>
                {followUpOption === 'تاريخ مخصص' && <input aria-label="تاريخ المتابعة المخصص" type="date" value={customDate} onChange={(event) => setCustomDate(event.target.value)} className="focus-ring mt-3 h-10 w-full rounded-lg border border-black/10 bg-white px-3 text-sm" />}
              </div>
            )}
          </div>

          <label className="block text-sm font-semibold text-ink-700">ملاحظات إدارية <span className="font-normal text-ink-500">(اختياري)</span>
            <textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows={3} placeholder="أضيفي أي تفاصيل تساعد فريق المتابعة..." className="focus-ring mt-2 w-full resize-none rounded-xl border border-black/10 bg-white p-3.5 text-sm text-ink-950 placeholder:text-ink-400" />
          </label>
        </div>

        <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="ghost" onClick={onClose}>إلغاء</Button>
          <Button disabled={sendToFollowUp && followUpOption === 'تاريخ مخصص' && !customDate} onClick={() => onConfirm({ reason, sendToFollowUp, followUpDate, notes })} className="bg-danger hover:bg-[#aa3e3e]" icon={<UserX className="size-4" />}>تأكيد عدم الحضور</Button>
        </div>
      </section>
    </div>
  )
}
