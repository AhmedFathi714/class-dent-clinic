import { describe, expect, it } from 'vitest'
import { clinicalSurfaces, conditionSupportsSurfaces, EMPTY_FINDING_DRAFT, isToothSpecificService } from './dentalChartWorkflow'

describe('dental chart workflow rules', () => {
  it('does not assume a blank tooth is healthy', () => {
    expect(EMPTY_FINDING_DRAFT.condition).toBe('')
  })

  it('only asks for surfaces for localized conditions', () => {
    expect(conditionSupportsSurfaces('CARIES')).toBe(true)
    expect(conditionSupportsSurfaces('MISSING')).toBe(false)
    expect(clinicalSurfaces('CROWN', ['OCCLUSAL'])).toEqual([])
    expect(clinicalSurfaces('FRACTURE', ['BUCCAL'])).toEqual(['BUCCAL'])
  })

  it('does not require tooth context for general services', () => {
    expect(isToothSpecificService('GENERAL')).toBe(false)
    expect(isToothSpecificService('ORTHODONTICS')).toBe(false)
    expect(isToothSpecificService('RESTORATIVE')).toBe(true)
  })
})
