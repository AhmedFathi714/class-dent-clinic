import { describe, expect, it, vi } from 'vitest'
import { completeCheckoutFlow } from './checkoutFlow'
import { checkoutIntentKey, clearCheckoutIntentKey } from './checkoutIntentLocator'

class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>()
  get length() { return this.values.size }
  clear() { this.values.clear() }
  getItem(key: string) { return this.values.get(key) ?? null }
  key(index: number) { return [...this.values.keys()][index] ?? null }
  removeItem(key: string) { this.values.delete(key) }
  setItem(key: string, value: string) { this.values.set(key, value) }
  entries() { return [...this.values.entries()] }
}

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

  it('keeps one opaque Checkout identity across remounts and clears it only after success', () => {
    const storage = new MemoryStorage()
    const appointmentId = '4ecabfc3-6f42-45c6-9f4d-9bcd35a0cf62'
    const first = checkoutIntentKey(storage, appointmentId, () => '82fb6dc6-0058-488f-98ba-1d04175c4884')
    const restored = checkoutIntentKey(storage, appointmentId, () => '66e3d084-5448-4f50-8c67-8e4afad3b5a5')
    expect(restored).toBe(first)
    expect(JSON.stringify(storage.entries())).not.toContain('125.00')
    clearCheckoutIntentKey(storage, appointmentId)
    expect(checkoutIntentKey(storage, appointmentId, () => '66e3d084-5448-4f50-8c67-8e4afad3b5a5')).not.toBe(first)
  })
})
