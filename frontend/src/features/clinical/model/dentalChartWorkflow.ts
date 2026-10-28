import type { DentalSurface } from '../../../shared/lib/userFacingLabels'
import type { DentalChartEvent } from '../../patients/api/patientApi'

const TOOTH_SPECIFIC_SERVICE_CATEGORIES = new Set(['RESTORATIVE', 'ENDODONTIC', 'SURGERY', 'PROSTHODONTIC', 'IMPLANTOLOGY'])
const SURFACE_RELEVANT_CONDITIONS = new Set<DentalChartEvent['condition']>(['CARIES', 'FILLED', 'FRACTURE', 'OTHER'])

export const EMPTY_FINDING_DRAFT = { condition: '' as const, surfaces: [] as DentalSurface[], notes: '' }

export function createContextualPerformedServiceDraft(toothNumbers: number[], clientLineId: string) {
  return {
    clientLineId,
    serviceId: '',
    serviceName: '',
    actualCharge: '',
    priceSource: 'MANUAL' as const,
    toothNumbers: [...toothNumbers],
    surfaces: [],
    note: null,
    zeroChargeReason: null,
  }
}

export function isToothSpecificService(category?: string) {
  return TOOTH_SPECIFIC_SERVICE_CATEGORIES.has(category ?? '')
}

export function conditionSupportsSurfaces(condition: DentalChartEvent['condition'] | '') {
  return condition !== '' && SURFACE_RELEVANT_CONDITIONS.has(condition)
}

export function clinicalSurfaces(condition: DentalChartEvent['condition'], surfaces: DentalSurface[]) {
  return conditionSupportsSurfaces(condition) ? surfaces : []
}
