import { describe, expect, it } from 'vitest'
import { visitAmountLabel } from './patientJourneyPresentation'

describe('patient journey presentation', () => {
  it('does not render a monetary label when the authorized Visit projection contains no charges', () => {
    expect(visitAmountLabel([
      { actualCharge: undefined },
      { actualCharge: null },
    ])).toBe('')
  })

  it('renders a total only when the authorized projection includes every service amount', () => {
    expect(visitAmountLabel([
      { actualCharge: '350.00' },
      { actualCharge: '900.00' },
    ])).toBe(' · 1250.00 ج.م')
  })
})
