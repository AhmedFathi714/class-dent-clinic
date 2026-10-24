import { AlertTriangle, ArrowLeft } from 'lucide-react'
import { Button } from '../../../shared/components/ui/Button'
import { DUPLICATE_REASON_LABELS, formatArabicDate } from '../model/patientPresentation'
import type { DuplicateCandidate } from '../model/types'
import { patientFileLabel } from '../model/patientFile'

interface Props {
  candidates: DuplicateCandidate[]
  busy: boolean
  onOpenPatient: (patientId: string) => void
  onOverride: () => void
  onBack: () => void
}

export function DuplicateWarningDialog({ candidates, busy, onOpenPatient, onOverride, onBack }: Props) {
  return (
    <>
        <header className="flex items-start gap-4 border-b border-black/[0.07] p-5 sm:p-6" role="alert" aria-labelledby="duplicate-title">
          <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-warning/10 text-warning"><AlertTriangle className="size-5" /></span>
          <div className="min-w-0 flex-1"><h2 id="duplicate-title" className="text-xl font-bold">قد يكون هذا المريض مسجلًا بالفعل</h2><p className="mt-2 text-sm leading-6 text-ink-500">وجدنا ملفًا أو أكثر ببيانات قريبة من البيانات التي أدخلتها. راجع الملفات قبل إنشاء مريض جديد.</p></div>
        </header>
        <div className="scrollbar-subtle flex-1 space-y-3 overflow-y-auto p-5 sm:p-6">
          {candidates.map(({ patient, reasons }) => (
            <article key={patient.id} className="rounded-2xl border border-warning/20 bg-warning/[0.045] p-4 sm:flex sm:items-center sm:justify-between sm:gap-4">
              <div><h3 className="font-bold">{patient.fullName}</h3><p className="mt-1 text-sm font-semibold text-ink-500">{patientFileLabel(patient.fileNumber)} · <span className="number-ltr">{patient.phone}</span></p>{patient.dateOfBirth && <p className="mt-1 text-xs text-ink-500">{formatArabicDate(patient.dateOfBirth)}</p>}<div className="mt-3 flex flex-wrap gap-2">{reasons.map((reason) => <span key={reason} className="rounded-full bg-warning/10 px-2.5 py-1 text-xs font-semibold text-warning">{DUPLICATE_REASON_LABELS[reason]}</span>)}</div></div>
              <Button variant="secondary" className="mt-4 w-full sm:mt-0 sm:w-auto" onClick={() => onOpenPatient(patient.id)} icon={<ArrowLeft className="size-4" />}>فتح الملف الموجود</Button>
            </article>
          ))}
        </div>
        <footer className="flex flex-col-reverse gap-2 border-t border-black/[0.07] p-5 sm:flex-row sm:justify-end sm:p-6">
          <Button variant="ghost" onClick={onBack} disabled={busy}>الرجوع للبيانات</Button>
          <Button className="bg-danger hover:bg-[#a83f3f]" onClick={onOverride} disabled={busy}>{busy ? 'جاري التسجيل…' : 'تسجيل شخص جديد رغم التشابه'}</Button>
        </footer>
    </>
  )
}
