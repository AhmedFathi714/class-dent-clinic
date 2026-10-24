import type { AgreementObligation } from '../api/orthodonticAgreementApi'

export function payableObligation(row: AgreementObligation) {
  return Boolean(row.chargeId)
    && Number(row.remaining) > 0
    && ['UPCOMING', 'DUE_TODAY', 'OUTSTANDING', 'OVERDUE', 'PARTIALLY_PAID'].includes(row.status)
}
