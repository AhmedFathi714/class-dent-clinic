import { describe, expect, it, vi } from 'vitest'
import { completeCheckoutFlow } from './checkoutFlow'

describe('completeCheckoutFlow', () => {
  it('retries Checkout without posting a second Payment after Checkout failure', async () => {
    const postPayment = vi.fn().mockResolvedValue({ id: 'payment-1' })
    const checkout = vi.fn().mockRejectedValueOnce(new Error('temporary failure')).mockResolvedValueOnce({ id: 'appointment-1' })
    let paymentPosted = false
    const run = () => completeCheckoutFlow({ paymentAlreadyPosted: paymentPosted, postPayment, checkout, onPaymentPosted: () => { paymentPosted = true } })

    await expect(run()).rejects.toThrow('temporary failure')
    await expect(run()).resolves.toEqual({ paymentPosted: true })
    expect(postPayment).toHaveBeenCalledTimes(1)
    expect(checkout).toHaveBeenCalledTimes(2)
  })
})
