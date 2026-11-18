import { describe, expect, it } from 'vitest'
import { allocatePaymentPiastres, formatPaymentPiastres, MAX_PAYMENT_PIASTRES, parsePaymentPiastres, totalPaymentPiastres } from './paymentMoney'

describe('Payment Workspace money', () => {
  it.each([
    ['0', 0n], ['0.00', 0n], ['0.1', 10n], ['10.10', 1010n],
    ['9999999999.99', 999_999_999_999n], ['19999999999.98', 1_999_999_999_998n],
  ] as const)('parses %s exactly', (amount, expected) => {
    expect(parsePaymentPiastres(amount)).toBe(expected)
  })

  it.each(['', ' 1.00', '1.00\n', '-1', '+1', '01.20', '.10', '1.', '0.001', '1e-1', '0x10'])('rejects malformed %j', (amount) => {
    expect(parsePaymentPiastres(amount)).toBeNull()
  })

  it('separates the maximum payment amount from exact aggregate balances', () => {
    const total = totalPaymentPiastres(['9999999999.99', '9999999999.99'])
    expect(MAX_PAYMENT_PIASTRES).toBe(999_999_999_999n)
    expect(total).toBe(1_999_999_999_998n)
    expect(formatPaymentPiastres(1_999_999_999_998n)).toBe('19999999999.98')
    expect(formatPaymentPiastres(1n)).toBe('0.01')
    expect(formatPaymentPiastres(0n)).toBe('0.00')
    expect(totalPaymentPiastres(['10.10', '20.201'])).toBeNull()
  })

  it('preserves identity and input order on full and partial allocations', () => {
    const charges = [{ id: 'oldest', due: '10.10' }, { id: 'next', due: '20.20' }]
    const allocate = (amount: bigint) => allocatePaymentPiastres(amount, charges, (charge) => charge.due)
    expect(allocate(3030n)).toEqual([{ id: 'oldest', amount: '10.10' }, { id: 'next', amount: '20.20' }])
    expect(allocate(3029n)).toEqual([{ id: 'oldest', amount: '10.10' }, { id: 'next', amount: '20.19' }])
    expect(allocate(1010n)).toEqual([{ id: 'oldest', amount: '10.10' }])
    expect(allocate(3031n)).toBeNull()
    expect(allocate(0n)).toBeNull()
  })

  it('rejects malformed sources even when an older source could cover the amount', () => {
    const sources = [{ id: 'oldest', available: '0.10' }, { id: 'invalid', available: '0.101' }]
    expect(allocatePaymentPiastres(10n, sources, (source) => source.available)).toBeNull()
  })
})
