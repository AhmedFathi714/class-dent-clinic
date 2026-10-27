import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { HeartPulse, Save } from 'lucide-react'
import { Button } from '../../../shared/components/ui/Button'
import { Card } from '../../../shared/components/ui/Card'
import { useAuth } from '../../auth/hooks/useAuth'
import { patientApi, type MedicalSafety, type PatientHealthIntake } from '../api/patientApi'

type Answer = 'YES' | 'NO' | 'NOT_RECORDED'
type TextField = 'allergies' | 'chronicConditions' | 'currentMedications' | 'importantMedicalNotes'
const questions: Array<{ code: string; label: string; field: TextField; detailsLabel: string }> = [
  { code: 'HAS_ALLERGIES', label: 'هل توجد حساسية معروفة؟', field: 'allergies', detailsLabel: 'تفاصيل الحساسية' },
  { code: 'HAS_CHRONIC_CONDITIONS', label: 'هل توجد أمراض أو حالات مزمنة؟', field: 'chronicConditions', detailsLabel: 'الأمراض أو الحالات' },
  { code: 'TAKES_MEDICATIONS', label: 'هل يتناول أدوية حاليًا؟', field: 'currentMedications', detailsLabel: 'الأدوية الحالية' },
  { code: 'HAS_IMPORTANT_MEDICAL_NOTES', label: 'هل توجد ملاحظة طبية مهمة؟', field: 'importantMedicalNotes', detailsLabel: 'الملاحظة المهمة' },
]

function initialQuestionnaire(data: MedicalSafety) {
  return Object.fromEntries(questions.map((question) => {
    const stored = data.questionnaire[question.code]
    return [question.code, stored ?? { answer: data[question.field] ? 'YES' : 'NOT_RECORDED', details: data[question.field] }]
  })) as MedicalSafety['questionnaire']
}

function intakeQuestionnaire(intake: PatientHealthIntake): MedicalSafety['questionnaire'] {
  return Object.fromEntries(questions.map((question) => {
    const stored = intake.questionnaire[question.code]
    return [question.code, stored ? { answer: stored.answer === 'UNKNOWN' ? 'NOT_RECORDED' : stored.answer, details: stored.details } : { answer: 'NOT_RECORDED', details: null }]
  })) as MedicalSafety['questionnaire']
}

export function MedicalSafetyCard({ patientId }: { patientId: string }) {
  const { accessToken, authorizationScopeKey, can } = useAuth()
  const client = useQueryClient()
  const query = useQuery({ queryKey: ['patient-medical-safety', patientId, authorizationScopeKey], queryFn: () => patientApi.medicalSafety(accessToken!, patientId), enabled: Boolean(accessToken && can('patients.view_clinical')) })
  const intakes = useQuery({ queryKey: ['patient-health-intakes', patientId, authorizationScopeKey], queryFn: () => patientApi.healthIntakes(accessToken!, patientId), enabled: Boolean(accessToken && can('patients.view_clinical')) })
  const pendingIntake = intakes.data?.find((item) => item.reviewState === 'PENDING_DOCTOR_REVIEW')
  const [draft, setDraft] = useState<MedicalSafety['questionnaire']>({})
  useEffect(() => { if (pendingIntake) setDraft(intakeQuestionnaire(pendingIntake)); else if (query.data) setDraft(initialQuestionnaire(query.data)) }, [query.data, pendingIntake])
  const save = useMutation({
    mutationFn: () => {
      const details = (code: string) => draft[code]?.answer === 'YES' ? draft[code]?.details?.trim() || null : null
      return patientApi.saveMedicalSafety(accessToken!, patientId, {
        allergies: details('HAS_ALLERGIES'), chronicConditions: details('HAS_CHRONIC_CONDITIONS'), currentMedications: details('TAKES_MEDICATIONS'), importantMedicalNotes: details('HAS_IMPORTANT_MEDICAL_NOTES'), questionnaire: draft, version: query.data?.version ?? 0,
      })
    },
    onSuccess: () => client.invalidateQueries({ queryKey: ['patient-medical-safety', patientId] }),
  })
  const confirmIntake = useMutation({
    mutationFn: () => {
      if (!pendingIntake) throw new Error('No pending intake')
      const details = (code: string) => draft[code]?.answer === 'YES' ? draft[code]?.details?.trim() || null : null
      return patientApi.confirmHealthIntake(accessToken!, patientId, pendingIntake.id, pendingIntake.changeStatus === 'NO_CHANGE'
        ? { expectedMedicalVersion: query.data?.version ?? 0 }
        : {
            expectedMedicalVersion: query.data?.version ?? 0,
            allergies: details('HAS_ALLERGIES'),
            chronicConditions: details('HAS_CHRONIC_CONDITIONS'),
            currentMedications: details('TAKES_MEDICATIONS'),
            importantMedicalNotes: details('HAS_IMPORTANT_MEDICAL_NOTES'),
            questionnaire: draft,
          })
    },
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['patient-medical-safety', patientId] }),
        client.invalidateQueries({ queryKey: ['patient-health-intakes', patientId] }),
        client.invalidateQueries({ queryKey: ['patient-history', patientId] }),
      ])
    },
  })
  if (!can('patients.view_clinical')) return null
  const editable = can('clinical.visit.edit')
  return <Card className="p-5 sm:p-6">
    <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="flex items-center gap-2 font-bold"><HeartPulse className="size-4 text-gold-500" />التاريخ الصحي</h2><p className="mt-1 text-xs text-ink-500">السجل الرسمي لا يتغير إلا بعد مراجعة الطبيب.</p></div>{editable && (pendingIntake ? <Button size="sm" variant="gold" icon={<Save className="size-3.5" />} disabled={!query.data || confirmIntake.isPending} onClick={() => confirmIntake.mutate()}>{confirmIntake.isPending ? 'جاري الاعتماد…' : pendingIntake.changeStatus === 'NO_CHANGE' ? 'تأكيد عدم وجود تغيير' : 'اعتماد المراجعة'}</Button> : <Button size="sm" variant="gold" icon={<Save className="size-3.5" />} disabled={!query.data || save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'جاري الحفظ…' : 'حفظ المراجعة'}</Button>)}</div>
    {pendingIntake && <div className="mt-4 rounded-xl border border-gold-400/50 bg-gold-50 p-4"><p className="font-bold">معلومات صحية أفاد بها المريض — تحتاج مراجعة الطبيب</p><p className="mt-1 text-xs text-ink-600">المصدر: إفادة المريض · سجّلها {pendingIntake.capturedByName} · {new Date(pendingIntake.capturedAt).toLocaleString('ar-EG')}</p>{pendingIntake.complaint && <p className="mt-3 text-sm"><b>الشكوى:</b> {pendingIntake.complaint}</p>}<p className="mt-2 text-xs font-bold text-amber-800">راجع الإجابات وعدّلها عند الحاجة قبل الاعتماد كسجل طبي رسمي.</p></div>}
    {query.isLoading ? <p className="mt-5 text-sm text-ink-500">جاري التحميل…</p> : query.isError ? <p className="mt-5 text-sm text-danger">تعذر تحميل التاريخ الصحي.</p> : <div className="mt-5 divide-y divide-black/[0.07] rounded-xl border border-black/[0.07]">{questions.map((question) => {
      const row = draft[question.code] ?? { answer: 'NOT_RECORDED' as Answer, details: null }
      return <div key={question.code} className="p-4"><div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center"><p className="text-sm font-bold">{question.label}</p>{editable ? <div className="flex gap-1 rounded-lg bg-black/[0.035] p-1">{([['YES','نعم'],['NO','لا'],['NOT_RECORDED','غير مسجل']] as Array<[Answer,string]>).map(([value,label]) => <button key={value} type="button" onClick={() => setDraft((current) => ({ ...current, [question.code]: { answer: value, details: value === 'YES' ? current[question.code]?.details ?? null : null } }))} className={`focus-ring rounded-md px-3 py-1.5 text-xs font-bold ${row.answer === value ? 'bg-ink-950 text-cream-50 shadow-sm' : 'text-ink-500'}`}>{label}</button>)}</div> : <span className={`w-fit rounded-full px-2.5 py-1 text-xs font-bold ${row.answer === 'YES' ? 'bg-warning/10 text-warning' : row.answer === 'NO' ? 'bg-success/10 text-success' : 'bg-black/[0.04] text-ink-500'}`}>{row.answer === 'YES' ? 'نعم' : row.answer === 'NO' ? 'لا' : 'غير مسجل'}</span>}</div>{row.answer === 'YES' && (editable ? <label className="mt-3 block text-xs font-bold text-ink-600">{question.detailsLabel}<textarea className="field mt-1 min-h-16 resize-y" value={row.details ?? ''} onChange={(event) => setDraft((current) => ({ ...current, [question.code]: { ...row, details: event.target.value } }))} /></label> : <p className="mt-2 whitespace-pre-wrap text-sm text-ink-700">{row.details || 'لم تسجل تفاصيل'}</p>)}</div>
    })}</div>}
    {query.data && <div className="mt-4 text-xs text-ink-500"><p>آخر مراجعة: {query.data.lastReviewedAt ? new Date(query.data.lastReviewedAt).toLocaleString('ar-EG') : 'لم تتم المراجعة'}{query.data.reviewedBy ? ` · ${query.data.reviewedBy}` : ''}</p>{query.data.history.length > 0 && <p className="mt-1">الإصدارات المحفوظة: {query.data.history.map((item) => `v${item.version}`).join(' · ')}</p>}</div>}
    {(save.isSuccess || confirmIntake.isSuccess) && <p className="mt-3 text-xs font-bold text-success">تم حفظ مراجعة التاريخ الصحي.</p>}{(save.isError || confirmIntake.isError) && <p className="mt-3 text-xs font-bold text-danger">تعذر الحفظ بسبب تحديث متزامن أو خطأ في الاتصال. أعد تحميل الصفحة.</p>}
  </Card>
}
