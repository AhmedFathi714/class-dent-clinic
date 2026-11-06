import { describe, expect, it } from 'vitest'
import type { CatalogService, TreatmentPlanItem } from '../../journey/api/journeyApi'
import { canonicalCatalogPrice } from '../model/treatmentBillingPricing'

const item = (estimatedCost: string | null): TreatmentPlanItem => ({
  serviceId: 'service-id',
  description: 'Synthetic treatment',
  estimatedCost,
})

const service = (overrides: Partial<CatalogService>): CatalogService => ({
  id: 'service-id',
  name: 'Synthetic service',
  category: 'GENERAL',
  referencePrice: '200.00',
  pricingMode: 'MANUAL_REQUIRED',
  defaultDurationMinutes: null,
  status: 'ACTIVE',
  businessCode: null,
  sourcePriceNote: null,
  restoration: null,
  ...overrides,
})

describe('treatment billing price presentation', () => {
  it('does not present a legacy estimate as an approved catalog price for MANUAL_REQUIRED services', () => {
    expect(canonicalCatalogPrice(item('200.00'), service({}), 1)).toBeNull()
  })

  it('uses the current approved catalog price instead of a stale legacy estimate', () => {
    expect(canonicalCatalogPrice(item('200.00'), service({
      pricingMode: 'APPROVED_DEFAULT',
      referencePrice: '750.00',
    }), 1)).toBe('750.00')
  })
})
