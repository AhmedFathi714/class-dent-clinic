import type { DentalSurface } from '../../../shared/lib/userFacingLabels'
import type { DentalChartEvent } from '../../patients/api/patientApi'
import type { TreatmentPlanItem, VisitLine } from '../../journey/api/journeyApi'

const TOOTH_SPECIFIC_SERVICE_CATEGORIES = new Set(['RESTORATIVE', 'ENDODONTIC', 'SURGERY', 'PROSTHODONTIC', 'IMPLANTOLOGY'])
const SURFACE_RELEVANT_CONDITIONS = new Set<DentalChartEvent['condition']>(['CARIES', 'FILLED', 'FRACTURE', 'OTHER'])

export const EMPTY_FINDING_DRAFT = { condition: '' as const, surfaces: [] as DentalSurface[], notes: '' }

export function createContextualPerformedServiceDraft(toothNumbers: number[], clientLineId: string) {
  return {
    clientLineId,
    serviceId: '',
    serviceName: '',
    clinicalStatus: 'COMPLETED' as const,
    quantity: 1,
    toothNumbers: [...toothNumbers],
    surfaces: [],
    note: null,
  }
}

export function appendIndependentClinicalService(lines: VisitLine[], clientLineId: string): VisitLine[] {
  return [...lines, createContextualPerformedServiceDraft([], clientLineId)]
}

export function canAutoSaveVisitDraft(input: {
  serviceLines: Array<Pick<VisitLine, 'serviceId' | 'quantity'>>
  treatmentPlanItems: Array<Pick<TreatmentPlanItem, 'description'>>
}) {
  return input.serviceLines.every((line) => Boolean(line.serviceId) && Number.isInteger(line.quantity) && line.quantity >= 1 && line.quantity <= 100)
    && input.treatmentPlanItems.every((item) => Boolean(item.description.trim()))
}

export function isToothSpecificService(category?: string) {
  return TOOTH_SPECIFIC_SERVICE_CATEGORIES.has(category ?? '')
}

export function supportsVariableServiceQuantity(pricingUnit?: string | null) {
  return pricingUnit === 'PER_UNIT'
}

export function conditionSupportsSurfaces(condition: DentalChartEvent['condition'] | '') {
  return condition !== '' && SURFACE_RELEVANT_CONDITIONS.has(condition)
}

export function clinicalSurfaces(condition: DentalChartEvent['condition'], surfaces: DentalSurface[]) {
  return conditionSupportsSurfaces(condition) ? surfaces : []
}
