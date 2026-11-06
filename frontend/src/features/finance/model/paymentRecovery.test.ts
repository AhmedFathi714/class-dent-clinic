import { describe, expect, it } from 'vitest'
import {
  financialCommandIdentity,
  isFinancialResponseCurrent,
} from './paymentRecovery'

describe('payment recovery response identity', () => {
  it('rejects delayed responses after either authorization or opaque envelope identity changes', () => {
    const identity = financialCommandIdentity('4ecabfc3-6f42-45c6-9f4d-9bcd35a0cf62')
    expect(isFinancialResponseCurrent('auth-a', identity, 'auth-a', identity)).toBe(true)
    expect(isFinancialResponseCurrent('auth-b', identity, 'auth-a', identity)).toBe(false)
    expect(isFinancialResponseCurrent('auth-a', financialCommandIdentity('82fb6dc6-0058-488f-98ba-1d04175c4884'), 'auth-a', identity)).toBe(false)
  })
})
