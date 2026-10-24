import { describe, expect, it } from 'vitest'
import { payableObligation } from '../model/payableObligation'

describe('orthodontic payable action eligibility', () => {
  it('does not expose adjustment/payment actions for legacy attendance charges before attendance', () => {
    expect(payableObligation({ chargeId: 'legacy-charge', remaining: '900.00', status: 'AWAITING_ATTENDANCE' } as never)).toBe(false)
  })

  it.each(['UPCOMING', 'DUE_TODAY', 'OUTSTANDING', 'OVERDUE', 'PARTIALLY_PAID'])('uses canonical payable state %s', (status) => {
    expect(payableObligation({ chargeId: 'recognized-charge', remaining: '900.00', status } as never)).toBe(true)
  })

  it('requires a recognized charge and positive remaining amount', () => {
    expect(payableObligation({ chargeId: null, remaining: '900.00', status: 'DUE_TODAY' } as never)).toBe(false)
    expect(payableObligation({ chargeId: 'settled-charge', remaining: '0.00', status: 'PAID' } as never)).toBe(false)
  })
})
