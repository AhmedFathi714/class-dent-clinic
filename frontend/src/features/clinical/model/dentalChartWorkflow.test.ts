import { describe, expect, it } from 'vitest'
import { appendIndependentClinicalService, canAutoSaveVisitDraft, clinicalSurfaces, conditionSupportsSurfaces, createContextualPerformedServiceDraft, EMPTY_FINDING_DRAFT, isToothSpecificService, supportsVariableServiceQuantity } from './dentalChartWorkflow'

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

  it('keeps tooth context without inventing a performed service or price', () => {
    const draft = createContextualPerformedServiceDraft([16], 'line-1')

    expect(draft).toEqual({
      clientLineId: 'line-1',
      serviceId: '',
      serviceName: '',
      clinicalStatus: 'COMPLETED',
      quantity: 1,
      toothNumbers: [16],
      surfaces: [],
      note: null,
    })
  })

  it('adds independent lines without deduplicating a clinically repeated service', () => {
    const first = { ...createContextualPerformedServiceDraft([16], 'line-1'), serviceId:'service-a', serviceName:'Synthetic filling' }
    const second = { ...createContextualPerformedServiceDraft([17], 'line-2'), serviceId:'service-a', serviceName:'Synthetic filling' }

    expect(appendIndependentClinicalService([first,second], 'line-3')).toMatchObject([
      {clientLineId:'line-1',serviceId:'service-a',toothNumbers:[16]},
      {clientLineId:'line-2',serviceId:'service-a',toothNumbers:[17]},
      {clientLineId:'line-3',serviceId:'',toothNumbers:[]},
    ])
  })

  it('waits for incomplete service and treatment-plan rows before automatic server draft save', () => {
    expect(canAutoSaveVisitDraft({
      serviceLines: [{ serviceId: '', quantity: 1 }],
      treatmentPlanItems: [],
    })).toBe(false)
    expect(canAutoSaveVisitDraft({
      serviceLines: [{ serviceId: 'service-1', quantity: 1 }],
      treatmentPlanItems: [{ description: '  ' }],
    })).toBe(false)
    expect(canAutoSaveVisitDraft({
      serviceLines: [{ serviceId: 'service-1', quantity: 1 }],
      treatmentPlanItems: [{ description: 'علاج محفوظ' }],
    })).toBe(true)
  })

  it('allows quantity editing only for catalog services explicitly priced per unit', () => {
    expect(supportsVariableServiceQuantity('PER_UNIT')).toBe(true)
    expect(supportsVariableServiceQuantity('PER_TOOTH')).toBe(false)
    expect(supportsVariableServiceQuantity('PER_CASE')).toBe(false)
    expect(supportsVariableServiceQuantity(undefined)).toBe(false)
  })
})
