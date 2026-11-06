import { describe, expect, it } from 'vitest'
import {
  clearFinancialRecoveryLocators,
  financialRecoveryEnvelopeIds,
  rememberFinancialRecoveryEnvelope,
  removeFinancialRecoveryEnvelope,
} from './financialRecoveryLocator'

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

describe('financial recovery browser locator', () => {
  it('persists opaque envelope identifiers only and never financial command data', () => {
    const storage = new MemoryStorage()
    const firstId = '4ecabfc3-6f42-45c6-9f4d-9bcd35a0cf62'
    const secondId = '82fb6dc6-0058-488f-98ba-1d04175c4884'
    rememberFinancialRecoveryEnvelope(storage, firstId)
    rememberFinancialRecoveryEnvelope(storage, secondId)

    expect(financialRecoveryEnvelopeIds(storage)).toEqual([firstId, secondId])
    const serializedStorage = JSON.stringify(storage.entries())
    expect(serializedStorage).not.toContain('125.00')
    expect(serializedStorage).not.toContain('CARD')
    expect(serializedStorage).not.toContain('patientId')
    expect(serializedStorage).not.toContain('supplierId')
    expect(serializedStorage).not.toContain('idempotencyKey')
  })

  it('deduplicates locators, removes one resolved envelope and clears only recovery locators at auth boundaries', () => {
    const storage = new MemoryStorage()
    const envelopeId = '4ecabfc3-6f42-45c6-9f4d-9bcd35a0cf62'
    storage.setItem('unrelated', 'keep')
    rememberFinancialRecoveryEnvelope(storage, envelopeId)
    rememberFinancialRecoveryEnvelope(storage, envelopeId)
    expect(financialRecoveryEnvelopeIds(storage)).toEqual([envelopeId])
    removeFinancialRecoveryEnvelope(storage, envelopeId)
    expect(financialRecoveryEnvelopeIds(storage)).toEqual([])
    rememberFinancialRecoveryEnvelope(storage, envelopeId)
    clearFinancialRecoveryLocators(storage)
    expect(storage.getItem('unrelated')).toBe('keep')
  })

  it('fails closed for malformed or non-UUID locator values', () => {
    const storage = new MemoryStorage()
    storage.setItem('classdent:financial-recovery-envelope-ids', JSON.stringify(['not-an-id', 5]))
    expect(financialRecoveryEnvelopeIds(storage)).toEqual([])
  })
})
