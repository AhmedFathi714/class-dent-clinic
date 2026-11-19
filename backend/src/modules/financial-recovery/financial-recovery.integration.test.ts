import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { db } from '../../shared/database/knex'
import type { AuthContext } from '../auth/auth.types'
import { FinancialRecoveryRepository } from './financial-recovery.repository'
import {
  FinancialRecoveryService,
  type FinancialRecoveryCommandAdapter,
  type PreparedFinancialRecoveryCommand,
} from './financial-recovery.service'

const enabled = process.env.RUN_DB_INTEGRATION === 'true'
const { assertSafeTestDatabase } = require('../../../scripts/test-database-guard') as { assertSafeTestDatabase: () => string }
if (enabled) assertSafeTestDatabase()

describe.skipIf(!enabled)('Financial recovery envelopes PostgreSQL integration', () => {
  let clinicId = '', branchId = '', otherBranchId = '', ownerId = '', receptionId = ''
  let executeCount = 0
  const now = new Date('2026-11-06T10:00:00.000Z')
  const context = (userId = receptionId, branches = [branchId], permissions = ['payments.create']): AuthContext => ({
    user: { mustChangePassword: false, temporaryPasswordExpiresAt: null, id: userId, username: 'fixture', email: 'fixture@example.invalid', name: 'Fixture', initials: 'F', status: 'ACTIVE' },
    clinic: { id: clinicId, name: 'Synthetic Clinic' },
    branches: branches.map((id) => ({ id, name: 'Synthetic Branch' })),
    roles: userId === ownerId ? ['OWNER'] : ['RECEPTION'],
    permissions,
  })
  const prepare = async (auth: AuthContext, input: Record<string, unknown>): Promise<PreparedFinancialRecoveryCommand> => {
    const command = input.command as Record<string, unknown>
    if (!auth.permissions.includes('payments.create')) throw Object.assign(new Error('Forbidden'), { statusCode: 403, code: 'AUTH_FORBIDDEN' })
    if (!auth.branches.some((branch) => branch.id === command.branchId)) throw Object.assign(new Error('Forbidden'), { statusCode: 403, code: 'AUTH_FORBIDDEN' })
    return {
      resourceType: 'PATIENT',
      resourceId: String(command.patientId),
      branchId: String(command.branchId),
      operationType: 'PAYMENT',
      idempotencyKey: String(command.idempotencyKey),
      canonicalVersion: 1,
      commandFingerprint: String(command.commandFingerprint),
      summary: { amount: String(command.amount), method: String(command.method) },
    }
  }
  const adapter: FinancialRecoveryCommandAdapter = {
    prepare,
    execute: async () => { executeCount += 1; return { status: 'RECORDED', result: { id: randomUUID() } } },
    verify: async () => ({ status: 'UNKNOWN' }),
  }
  const branchAdapter: FinancialRecoveryCommandAdapter = {
    prepare: async (auth, input) => {
      const branchCommand = input.command as Record<string, unknown>
      if (!auth.permissions.includes('expenses.create')) throw Object.assign(new Error('Forbidden'), { statusCode: 403, code: 'AUTH_FORBIDDEN' })
      if (!auth.branches.some((branch) => branch.id === branchCommand.branchId)) throw Object.assign(new Error('Forbidden'), { statusCode: 403, code: 'AUTH_FORBIDDEN' })
      return {
        resourceType: 'BRANCH',
        resourceId: String(branchCommand.branchId),
        branchId: String(branchCommand.branchId),
        operationType: 'EXPENSE',
        idempotencyKey: String(branchCommand.idempotencyKey),
        canonicalVersion: 1,
        commandFingerprint: String(branchCommand.commandFingerprint),
        summary: { amount: String(branchCommand.amount), method: String(branchCommand.method) },
      }
    },
    execute: async () => ({ status: 'RECORDED', result: { id: randomUUID() } }),
    verify: async () => ({ status: 'UNKNOWN' }),
  }
  const service = new FinancialRecoveryService(new FinancialRecoveryRepository(db), { PATIENT: adapter }, () => now)
  const command = (overrides: Record<string, unknown> = {}) => ({
    patientId: randomUUID(),
    branchId,
    amount: '125.00',
    method: 'CARD',
    idempotencyKey: randomUUID(),
    commandFingerprint: randomUUID().replaceAll('-', ''),
    ...overrides,
  })
  const request = (original: Record<string, unknown>, recoveryId = randomUUID()) => ({ recoveryId, resourceType: 'PATIENT', operationType: 'PAYMENT', command: original })

  beforeAll(async () => {
    const reception = await db('users').where({ email: 'reception@classdent.local' }).first()
    const owner = await db('users').where({ email: 'owner@classdent.local' }).first()
    if (!reception || !owner) throw new Error('Synthetic auth seed is required')
    clinicId = reception.clinic_id; receptionId = reception.id; ownerId = owner.id
    const branches = await db('branches').where({ clinic_id: clinicId }).orderBy('created_at')
    if (!branches[0]) throw new Error('Synthetic branch seed is required')
    branchId = branches[0].id
    otherBranchId = branches[1]?.id ?? randomUUID()
  })

  afterAll(async () => {
    if (clinicId) await db('financial_recovery_envelopes').where({ clinic_id: clinicId }).delete()
    await db.destroy()
  })

  it('persists one immutable intent and create/list never execute it', async () => {
    executeCount = 0
    const original = command()
    const recoveryId = randomUUID()
    const created = await service.create(context(), request(original, recoveryId))
    const replay = await service.create(context(), request(original, recoveryId))
    const concurrentTabReplay = await service.create(context(), request(original, randomUUID()))

    expect(created.id).toBe(recoveryId)
    expect(replay.id).toBe(created.id)
    expect(concurrentTabReplay.id).toBe(created.id)
    expect(executeCount).toBe(0)
    await expect(service.list(context())).resolves.toEqual([expect.objectContaining({ id: created.id, resourceId: original.patientId, status: 'OPEN' })])
    expect(executeCount).toBe(0)
    const stored = await db('financial_recovery_envelopes').where({ id: created.id }).first()
    expect(stored).toMatchObject({ idempotency_key: original.idempotencyKey, command_fingerprint: original.commandFingerprint, canonical_version: 1, status: 'OPEN' })
  })

  it('rejects changed intent and concurrent replacements for the same scope', async () => {
    const original = command()
    await service.create(context(), request(original))
    await expect(service.create(context(), request({ ...original, amount: '126.00', commandFingerprint: randomUUID().replaceAll('-', '') }))).rejects.toMatchObject({ statusCode: 409, code: 'FINANCIAL_RECOVERY_CONFLICT' })
  })

  it('isolates ownership and revalidates branch plus live permission before disclosure or execution', async () => {
    const original = command()
    const created = await service.create(context(), request(original))

    await expect(service.get(context(ownerId), created.id)).rejects.toMatchObject({ statusCode: 404 })
    await expect(service.get(context(receptionId, [otherBranchId]), created.id)).rejects.toMatchObject({ statusCode: 403 })
    await expect(service.execute(context(receptionId, [branchId], []), created.id)).rejects.toMatchObject({ statusCode: 403 })
    expect(executeCount).toBe(0)
    expect(await db('financial_recovery_envelopes').where({ id: created.id, status: 'OPEN' }).first()).toBeTruthy()
  })

  it('keeps expired unknown evidence verifiable but refuses execution', async () => {
    const original = command()
    const created = await service.create(context(), request(original))
    await db('financial_recovery_envelopes').where({ id: created.id }).update({ expires_at: new Date('2026-11-05T10:00:00.000Z') })

    await expect(service.verify(context(), created.id)).resolves.toMatchObject({ envelope: { id: created.id, expired: true }, outcome: { status: 'UNKNOWN' } })
    await expect(service.execute(context(), created.id)).rejects.toMatchObject({ statusCode: 410, code: 'FINANCIAL_RECOVERY_EXPIRED' })
    expect(await db('financial_recovery_envelopes').where({ id: created.id, status: 'OPEN' }).first()).toBeTruthy()
  })

  it('resolves the same envelope after a canonical recorded outcome without a second execution', async () => {
    const original = command()
    const created = await service.create(context(), request(original))
    adapter.verify = async () => ({ status: 'RECORDED', result: { id: randomUUID() } })

    const result = await service.verify(context(), created.id)
    expect(result.outcome.status).toBe('RECORDED')
    expect(executeCount).toBe(0)
    expect(await db('financial_recovery_envelopes').where({ id: created.id, status: 'COMPLETED' }).first()).toBeTruthy()
  })

  it('supports a branch-scoped expense intent and revalidates live branch permission', async () => {
    const branchService = new FinancialRecoveryService(new FinancialRecoveryRepository(db), { BRANCH: branchAdapter }, () => now)
    const expenseCommand = {
      branchId,
      categoryId: randomUUID(),
      amount: '125.00',
      method: 'CASH',
      idempotencyKey: randomUUID(),
      commandFingerprint: randomUUID().replaceAll('-', ''),
    }
    const created = await branchService.create(
      context(receptionId, [branchId], ['expenses.create']),
      { recoveryId: randomUUID(), resourceType: 'BRANCH', resourceId: branchId, operationType: 'EXPENSE', command: expenseCommand },
    )

    expect(created).toMatchObject({ resourceType: 'BRANCH', resourceId: branchId, operationType: 'EXPENSE', status: 'OPEN' })
    await expect(branchService.get(context(receptionId, [otherBranchId], ['expenses.create']), created.id)).rejects.toMatchObject({ statusCode: 403 })
  })
})
