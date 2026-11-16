const STORAGE_KEY = 'classdent:checkout-intent-keys'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function read(storage: Storage): Record<string, string> {
  const serialized = storage.getItem(STORAGE_KEY)
  if (!serialized) return {}
  try {
    const value = JSON.parse(serialized) as unknown
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    return Object.fromEntries(Object.entries(value).filter(([appointmentId, key]) => UUID.test(appointmentId) && typeof key === 'string' && UUID.test(key)))
  } catch {
    return {}
  }
}

export function checkoutIntentKey(storage: Storage, appointmentId: string, create = () => crypto.randomUUID()) {
  if (!UUID.test(appointmentId)) throw new Error('Invalid checkout appointment identifier')
  const existing = read(storage)
  if (existing[appointmentId]) return existing[appointmentId]
  const key = create()
  if (!UUID.test(key)) throw new Error('Invalid checkout intent identifier')
  storage.setItem(STORAGE_KEY, JSON.stringify({ ...existing, [appointmentId]: key }))
  return key
}

export function clearCheckoutIntentKey(storage: Storage, appointmentId: string) {
  const existing = read(storage)
  delete existing[appointmentId]
  if (Object.keys(existing).length) storage.setItem(STORAGE_KEY, JSON.stringify(existing))
  else storage.removeItem(STORAGE_KEY)
}
