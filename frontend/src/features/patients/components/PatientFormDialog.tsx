import { useRef, useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Button } from '../../../shared/components/ui/Button'
import { Dialog, DialogActions } from '../../../shared/components/ui/Dialog'
import { useUnsavedChanges } from '../../../shared/hooks/useUnsavedChanges'
import { confirmAction } from '../../../shared/lib/confirmAction'
import { showSuccess } from '../../../shared/lib/notifications'
import { useAuth } from '../../auth/hooks/useAuth'
import { patientApi, PatientApiError } from '../api/patientApi'
import { EMPTY_PATIENT_FORM, validatePatientForm, type PatientFormErrors } from '../model/patientForm'
import type { DuplicateCandidate, Patient, PatientFormInput } from '../model/types'
import { DuplicateWarningDialog } from './DuplicateWarningDialog'
import { PatientFormFields } from './PatientFormFields'

function formFromPatient(patient?: Patient): PatientFormInput {
  if (!patient) return { ...EMPTY_PATIENT_FORM }
  return {
    fullName: patient.fullName, phone: patient.phone, secondaryPhone: patient.secondaryPhone ?? '',
    email: patient.email ?? '', dateOfBirth: patient.dateOfBirth ?? '', gender: patient.gender ?? '',
    address: patient.address ?? '', emergencyContactName: patient.emergencyContactName ?? '',
    emergencyContactPhone: patient.emergencyContactPhone ?? '', emergencyContactRelationship: patient.emergencyContactRelationship ?? '',
    occupation: patient.occupation ?? '', referralSource: patient.referralSource ?? '', referralSourceNote: patient.referralSourceNote ?? '',
  }
}

interface Props {
  mode: 'create' | 'edit'
  patient?: Patient
  onClose: () => void
  onSaved: (patient: Patient) => void
  onOpenExisting?: (patientId: string) => void
}

export function PatientFormDialog({ mode, patient, onClose, onSaved, onOpenExisting }: Props) {
  const { accessToken, authorizationScopeKey, currentUser } = useAuth()
  const queryClient = useQueryClient()
  const initial = formFromPatient(patient)
  const [form, setForm] = useState<PatientFormInput>(initial)
  const [errors, setErrors] = useState<PatientFormErrors>({})
  const [message, setMessage] = useState('')
  const [duplicates, setDuplicates] = useState<DuplicateCandidate[]>([])
  const [view, setView] = useState<'form' | 'duplicates'>('form')
  const initialRegistrationBranchId = currentUser?.branches[0]?.id ?? ''
  const [registrationBranchId, setRegistrationBranchId] = useState(initialRegistrationBranchId)
  const registrationIdempotencyKey = useRef(crypto.randomUUID())
  const dirty = JSON.stringify(form) !== JSON.stringify(initial) || (mode === 'create' && registrationBranchId !== initialRegistrationBranchId)
  useUnsavedChanges(dirty)

  const mutation = useMutation<Patient, Error, boolean>({
    mutationFn: (allowPossibleDuplicate = false) => mode === 'create'
      ? patientApi.create(accessToken!, {
          ...form,
          registrationBranchId,
          idempotencyKey: registrationIdempotencyKey.current,
          ...(allowPossibleDuplicate ? { allowPossibleDuplicate: true } : {}),
        })
        .then((result) => result.patient)
      : patientApi.update(accessToken!, patient!.id, form),
    onSuccess: async (saved) => {
      queryClient.setQueryData(['patient', saved.id, authorizationScopeKey], saved)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['patients'] }),
        queryClient.invalidateQueries({ queryKey: ['patient-history', saved.id] }),
      ])
      await showSuccess(mode === 'create' ? 'تم تسجيل الشخص بنجاح' : 'تم حفظ التغييرات بنجاح')
      onClose(); onSaved(saved)
    },
    onError: (mutationError) => {
      if (mode === 'create' && mutationError instanceof PatientApiError && mutationError.code === 'POSSIBLE_PATIENT_DUPLICATE') {
        setDuplicates(mutationError.details?.duplicateCandidates ?? [])
        setView('duplicates')
        return
      }
      setMessage(mutationError instanceof PatientApiError && [400, 422].includes(mutationError.status)
        ? 'راجع البيانات المدخلة وتأكد من صحتها.' : `تعذر ${mode === 'create' ? 'تسجيل الشخص' : 'حفظ التغييرات'}. حاول مرة أخرى.`)
    },
  })

  async function closeSafely() {
    if (dirty) {
      const createMode = mode === 'create'
      const leave = await confirmAction({
        title: createMode ? 'لديك بيانات لم يتم حفظها' : 'لديك تغييرات غير محفوظة',
        description: createMode ? 'إذا أغلقت النافذة الآن، ستفقد البيانات التي أدخلتها.' : 'إذا أغلقت النافذة الآن، ستفقد التغييرات التي أجريتها.',
        confirmLabel: 'إغلاق بدون حفظ',
        cancelLabel: createMode ? 'متابعة الإدخال' : 'متابعة التعديل',
        tone: 'danger',
      })
      if (!leave) return
    }
    onClose()
  }

  function submit(event: FormEvent) {
    event.preventDefault(); setMessage('')
    if (mode === 'create' && !registrationBranchId) {
      setMessage('اختر فرع التسجيل قبل حفظ المريض.')
      return
    }
    const validation = validatePatientForm(form)
    setErrors(validation)
    if (Object.keys(validation).length > 0) return
    mutation.mutate(false)
  }

  const isDuplicateReview = view === 'duplicates'
  return (
    <Dialog
      title={isDuplicateReview ? 'قد يكون هذا المريض مسجلًا بالفعل' : mode === 'create' ? 'تسجيل شخص جديد' : 'تعديل بيانات المريض'}
      description={isDuplicateReview ? 'وجدنا ملفًا أو أكثر ببيانات قريبة من البيانات التي أدخلتها. راجع الملفات قبل إنشاء مريض جديد.' : mode === 'create' ? 'سجّل بيانات التواصل الأساسية للحجز. رقم الملف يصدر عند أول حضور.' : patient?.fileNumber}
      onClose={closeSafely}
      size="lg"
      busy={mutation.isPending}
      footer={isDuplicateReview ? <DialogActions><Button variant="ghost" onClick={() => setView('form')} disabled={mutation.isPending}>الرجوع للبيانات</Button><Button className="bg-danger hover:bg-[#a83f3f]" onClick={() => mutation.mutate(true)} disabled={mutation.isPending}>{mutation.isPending ? 'جاري التسجيل…' : 'تسجيل شخص جديد رغم التشابه'}</Button></DialogActions> : <DialogActions><Button variant="ghost" onClick={() => void closeSafely()} disabled={mutation.isPending}>إلغاء</Button><Button type="submit" form="patient-form" disabled={(mode === 'edit' && !dirty) || mutation.isPending}>{mutation.isPending ? 'جاري الحفظ…' : mode === 'create' ? 'تسجيل الشخص' : 'حفظ التغييرات'}</Button></DialogActions>}
    >
        {isDuplicateReview ? <DuplicateWarningDialog
          candidates={duplicates}
          onOpenPatient={(id) => { onClose(); onOpenExisting?.(id) }}
        /> : <>
          <form id="patient-form" onSubmit={submit} noValidate>
              {mode === 'create' && <label className="mb-5 block text-sm font-bold text-ink-800">
                فرع التسجيل
                <select aria-label="فرع التسجيل" value={registrationBranchId} onChange={(event) => setRegistrationBranchId(event.target.value)} disabled={mutation.isPending} className="focus-ring mt-2 min-h-11 w-full rounded-xl border border-black/10 bg-white px-3 text-sm font-semibold text-ink-950">
                  {currentUser?.branches.length !== 1 && <option value="">اختر الفرع</option>}
                  {currentUser?.branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
                </select>
                <span className="mt-1.5 block text-xs font-medium text-ink-500">يحدد الفرع المصرح له بفتح الملف قبل أول حجز.</span>
              </label>}
              <PatientFormFields value={form} onChange={(value) => { setForm(value); setErrors({}) }} showAdditionalInitially={mode === 'edit'} disabled={mutation.isPending} errors={errors} />{message && <p role="alert" className="mt-4 rounded-xl bg-danger/[0.07] px-4 py-3 text-sm text-danger">{message}</p>}
          </form>
        </>}
    </Dialog>
  )
}
