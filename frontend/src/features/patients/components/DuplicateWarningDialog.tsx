import { ArrowLeft } from 'lucide-react'
import { Button } from '../../../shared/components/ui/Button'
import { DUPLICATE_REASON_LABELS, formatArabicDate } from '../model/patientPresentation'
import type { DuplicateCandidate } from '../model/types'
import { patientFileLabel } from '../model/patientFile'

interface Props {
  candidates: DuplicateCandidate[]
  onOpenPatient: (patientId: string) => void
}

export function DuplicateWarningDialog({ candidates, onOpenPatient }: Props) {
  return (
    <div role="alert" className="space-y-3">
          {candidates.map(({ patient, reasons }) => (
            <article key={patient.id} className="rounded-2xl border border-warning/20 bg-warning/[0.045] p-4 sm:flex sm:items-center sm:justify-between sm:gap-4">
              <div><h3 className="font-bold">{patient.fullName}</h3><p className="mt-1 text-sm font-semibold text-ink-500">{patientFileLabel(patient.fileNumber)} · <span className="number-ltr">{patient.phone}</span></p>{patient.dateOfBirth && <p className="mt-1 text-xs text-ink-500">{formatArabicDate(patient.dateOfBirth)}</p>}<div className="mt-3 flex flex-wrap gap-2">{reasons.map((reason) => <span key={reason} className="rounded-full bg-warning/10 px-2.5 py-1 text-xs font-semibold text-warning">{DUPLICATE_REASON_LABELS[reason]}</span>)}</div></div>
              <Button variant="secondary" className="mt-4 w-full sm:mt-0 sm:w-auto" onClick={() => onOpenPatient(patient.id)} icon={<ArrowLeft className="size-4" />}>فتح الملف الموجود</Button>
            </article>
          ))}
    </div>
  )
}
