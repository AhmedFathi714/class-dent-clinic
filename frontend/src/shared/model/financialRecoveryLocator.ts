const STORAGE_KEY = 'classdent:financial-recovery-envelope-ids'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function financialRecoveryEnvelopeIds(storage: Storage) {
  const value = storage.getItem(STORAGE_KEY)
  if (!value) return []
  try {
    const ids = JSON.parse(value) as unknown
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string' || !UUID.test(id))) return []
    return [...new Set(ids)]
  } catch {
    return []
  }
}

export function rememberFinancialRecoveryEnvelope(storage: Storage, envelopeId: string) {
  if (!UUID.test(envelopeId)) return
  storage.setItem(STORAGE_KEY, JSON.stringify([...new Set([...financialRecoveryEnvelopeIds(storage), envelopeId])]))
}

export function removeFinancialRecoveryEnvelope(storage: Storage, envelopeId: string) {
  const remaining = financialRecoveryEnvelopeIds(storage).filter((id) => id !== envelopeId)
  if (remaining.length) storage.setItem(STORAGE_KEY, JSON.stringify(remaining))
  else storage.removeItem(STORAGE_KEY)
}

export function clearFinancialRecoveryLocators(storage: Storage) {
  storage.removeItem(STORAGE_KEY)
}
