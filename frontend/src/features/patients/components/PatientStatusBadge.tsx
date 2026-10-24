import { Badge } from '../../../shared/components/ui/Badge'
import { STATUS_LABELS } from '../model/patientPresentation'
import type { PatientStatus } from '../model/types'

export function PatientStatusBadge({ status }: { status: PatientStatus }) {
  return <Badge tone={status === 'ACTIVE' ? 'success' : 'neutral'}>{STATUS_LABELS[status]}</Badge>
}
