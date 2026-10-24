import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { Button } from '../../../shared/components/ui/Button'
import { Card } from '../../../shared/components/ui/Card'
import { showSuccess } from '../../../shared/lib/notifications'
import { useAuth } from '../../auth/hooks/useAuth'
import { patientApi, type PatientHealthIntake, type PatientReportedAnswer } from '../api/patientApi'

const questions = [
  ['HAS_ALLERGIES', 'هل توجد حساسية معروفة؟', 'تفاصيل الحساسية'],
  ['HAS_CHRONIC_CONDITIONS', 'هل توجد أمراض أو حالات مزمنة؟', 'تفاصيل الحالة'],
  ['TAKES_MEDICATIONS', 'هل يتناول أدوية حاليًا؟', 'الأدوية الحالية'],
  ['HAS_IMPORTANT_MEDICAL_NOTES', 'هل توجد معلومة صحية مهمة؟', 'التفاصيل'],
] as const

export function PatientReportedIntakeDialog({ patientId, appointmentId, isFirstVisit, onClose, onSaved }: {
  patientId: string
  appointmentId: string
  isFirstVisit: boolean
  onClose: () => void
  onSaved: () => void
}) {
  const { accessToken } = useAuth()
  const client = useQueryClient()
  const [complaint, setComplaint] = useState('')
  const [changeStatus, setChangeStatus] = useState<PatientHealthIntake['changeStatus']>(isFirstVisit ? 'FIRST_VISIT' : 'UNKNOWN')
  const [answers, setAnswers] = useState<Record<string, PatientReportedAnswer>>({})
  const mutation = useMutation({
    mutationFn: () => patientApi.createHealthIntake(accessToken!, patientId, {
      appointmentId,
      complaint: complaint.trim() || null,
      changeStatus,
      questionnaire: answers,
    }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['patient-health-intakes', patientId] })
      await showSuccess('تم تسجيل إفادة المريض وإرسالها لمراجعة الطبيب')
      onSaved()
    },
  })
  const complete = questions.every(([code]) => Boolean(answers[code]))
  const needsComplaint = changeStatus === 'FIRST_VISIT' || changeStatus === 'CHANGE_REPORTED'
  const update = (code: string, answer: PatientReportedAnswer['answer'], details?: string) => setAnswers((current) => ({ ...current, [code]: { answer, details: answer === 'YES' ? details ?? current[code]?.details ?? null : null } }))

  return <div className="fixed inset-0 z-50 grid place-items-center bg-black/45 p-4" role="dialog" aria-modal="true">
    <Card className="max-h-[92vh] w-full max-w-2xl overflow-y-auto p-5 sm:p-6">
      <div className="flex items-start justify-between gap-3"><div><p className="text-xs font-bold text-gold-500">إفادة المريض قبل الكشف</p><h2 className="mt-1 text-xl font-bold">تحديث المعلومات الصحية</h2><p className="mt-2 text-sm text-ink-500">هذه إجابات أفاد بها المريض، وليست تاريخًا صحيًا رسميًا حتى يراجعها الطبيب.</p></div><Button size="icon" variant="ghost" icon={<X className="size-4" />} onClick={onClose} /></div>
      {!isFirstVisit && <label className="mt-5 block text-xs font-bold">هل توجد تغييرات منذ آخر زيارة؟<select className="field mt-1.5" value={changeStatus} onChange={(event) => setChangeStatus(event.target.value as PatientHealthIntake['changeStatus'])}><option value="UNKNOWN">المريض غير متأكد</option><option value="NO_CHANGE">لا يوجد تغيير</option><option value="CHANGE_REPORTED">يوجد تغيير</option></select></label>}
      <label className="mt-4 block text-xs font-bold">الشكوى أو سبب الزيارة{needsComplaint ? '' : ' — اختياري'}<textarea className="field mt-1.5 min-h-20" value={complaint} onChange={(event) => setComplaint(event.target.value)} maxLength={2000} /></label>
      <div className="mt-5 divide-y divide-black/[0.07] rounded-xl border border-black/[0.07]">{questions.map(([code, label, detailsLabel]) => { const row = answers[code]; return <div key={code} className="p-4"><div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center"><p className="text-sm font-bold">{label}</p><div className="flex gap-1 rounded-lg bg-black/[0.035] p-1">{([['YES','نعم'],['NO','لا'],['UNKNOWN','غير متأكد']] as const).map(([value, text]) => <button key={value} type="button" onClick={() => update(code, value)} className={`focus-ring rounded-md px-3 py-1.5 text-xs font-bold ${row?.answer === value ? 'bg-ink-950 text-cream-50' : 'text-ink-500'}`}>{text}</button>)}</div></div>{row?.answer === 'YES' && <label className="mt-3 block text-xs font-bold text-ink-600">{detailsLabel}<textarea className="field mt-1 min-h-16" value={row.details ?? ''} onChange={(event) => update(code, 'YES', event.target.value)} /></label>}</div> })}</div>
      {mutation.isError && <p className="mt-4 rounded-xl bg-danger/[0.07] p-3 text-sm text-danger">تعذر حفظ الإفادة. قد تكون مسجلة بالفعل لهذا الموعد.</p>}
      <div className="mt-5 flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>إلغاء</Button><Button variant="gold" disabled={mutation.isPending || !complete || (needsComplaint && !complaint.trim())} onClick={() => mutation.mutate()}>{mutation.isPending ? 'جاري الحفظ…' : 'إرسال لمراجعة الطبيب'}</Button></div>
    </Card>
  </div>
}
