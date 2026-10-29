import { describe, expect, it } from 'vitest'
import {
  clearPendingFinancialCommands,
  financialCommandIdentity,
  isFinancialResponseCurrent,
  loadPendingFinancialCommand,
  pendingFinancialCommandKey,
  savePendingFinancialCommand,
  type PendingFinancialCommand,
} from './paymentRecovery'

class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>()
  get length() { return this.values.size }
  clear() { this.values.clear() }
  getItem(key: string) { return this.values.get(key) ?? null }
  key(index: number) { return [...this.values.keys()][index] ?? null }
  removeItem(key: string) { this.values.delete(key) }
  setItem(key: string, value: string) { this.values.set(key, value) }
}

const scope = { userId: 'user-1', clinicId: 'clinic-1', patientId: 'patient-1', branchId: 'branch-1' }
const command: PendingFinancialCommand = {
  operationType: 'PAYMENT',
  createdAt: '2026-10-29T10:00:00.000Z',
  command: { patientId: 'patient-1', branchId: 'branch-1', amount: '125.00', method: 'CARD', idempotencyKey: 'stable-key' },
}

describe('payment recovery storage', () => {
  it('restores only the exact user, clinic, patient, branch, and operation command', () => {
    const storage = new MemoryStorage()
    savePendingFinancialCommand(storage, scope, command)
    expect(loadPendingFinancialCommand(storage, scope)).toEqual(command)
    expect(loadPendingFinancialCommand(storage, { ...scope, patientId: 'patient-2' })).toBeNull()
    expect(financialCommandIdentity(scope, command)).toContain(':PAYMENT:stable-key')
  })

  it('keeps one unresolved financial command per exact scope', () => {
    const storage = new MemoryStorage()
    savePendingFinancialCommand(storage, scope, command)
    const replacement: PendingFinancialCommand = {
      ...command,
      operationType: 'PREPAYMENT',
      command: { ...command.command, idempotencyKey: 'replacement-key' },
    }
    savePendingFinancialCommand(storage, scope, replacement)
    expect(storage.length).toBe(1)
    expect(loadPendingFinancialCommand(storage, scope)).toEqual(replacement)
  })

  it('rejects delayed responses after either authorization or patient command scope changes', () => {
    const identity = financialCommandIdentity(scope, command)
    expect(isFinancialResponseCurrent('auth-a', identity, 'auth-a', identity)).toBe(true)
    expect(isFinancialResponseCurrent('auth-b', identity, 'auth-a', identity)).toBe(false)
    expect(isFinancialResponseCurrent('auth-a', financialCommandIdentity({ ...scope, patientId: 'patient-2' }, command), 'auth-a', identity)).toBe(false)
  })

  it('removes all local pending finance commands at an authentication boundary', () => {
    const storage = new MemoryStorage()
    savePendingFinancialCommand(storage, scope, command)
    storage.setItem('unrelated', 'keep')
    clearPendingFinancialCommands(storage)
    expect(storage.getItem(pendingFinancialCommandKey(scope))).toBeNull()
    expect(storage.getItem('unrelated')).toBe('keep')
  })

  it('fails closed when stored command data is malformed', () => {
    const storage = new MemoryStorage()
    storage.setItem(pendingFinancialCommandKey(scope), '{bad json')
    expect(loadPendingFinancialCommand(storage, scope)).toBeNull()
  })
})
