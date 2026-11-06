import type { CatalogService, TreatmentPlanItem } from '../../journey/api/journeyApi'

export function canonicalCatalogPrice(_item: TreatmentPlanItem, service: CatalogService, unitCount: number) {
  if (service.restoration?.unitPrice && service.restoration.priceVersionId) {
    return (Number(service.restoration.unitPrice) * unitCount).toFixed(2)
  }
  if (service.pricingMode === 'APPROVED_DEFAULT' && service.referencePrice && Number(service.referencePrice) > 0) {
    return Number(service.referencePrice).toFixed(2)
  }
  return null
}
