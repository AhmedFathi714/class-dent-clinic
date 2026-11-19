import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { db } from '../../shared/database/knex'
import type { AuthContext } from '../auth/auth.types'
import { FormDraftRepository } from './form-draft.repository'
import { FormDraftService } from './form-draft.service'

const enabled = process.env.RUN_DB_INTEGRATION === 'true'
const { assertSafeTestDatabase } = require('../../../scripts/test-database-guard') as { assertSafeTestDatabase: () => string }
if (enabled) assertSafeTestDatabase()

describe.skipIf(!enabled)('Secure form drafts PostgreSQL integration', () => {
  let clinicId = '', branchId = '', receptionId = '', ownerId = ''
  const scopeKey = `appointment:test:${randomUUID()}`
  let databaseNow = new Date(0)
  const service = new FormDraftService(new FormDraftRepository(db), () => databaseNow)
  const context = (userId: string, branches = [branchId]): AuthContext => ({
    user: { mustChangePassword: false, temporaryPasswordExpiresAt: null, id: userId, username: 'fixture', email: 'fixture@example.invalid', name: 'Fixture', initials: 'F', status: 'ACTIVE' },
    clinic: { id: clinicId, name: 'Class Dent' },
    branches: branches.map((id) => ({ id, name: 'Fixture Branch' })),
    roles: userId === ownerId ? ['OWNER'] : ['RECEPTION'],
    permissions: ['appointments.create'],
  })

  beforeAll(async () => {
    databaseNow = new Date((await db.raw('select now() as value')).rows[0].value)
    const reception = await db('users').where({ email: 'reception@classdent.local' }).first()
    const owner = await db('users').where({ email: 'owner@classdent.local' }).first()
    if (!reception || !owner) throw new Error('Synthetic auth seed is required')
    clinicId = reception.clinic_id; receptionId = reception.id; ownerId = owner.id
    const branch = await db('user_branches').where({ user_id: receptionId }).first()
    if (!branch) throw new Error('Synthetic Reception branch is required')
    branchId = branch.branch_id
  })

  afterAll(async () => {
    if (clinicId) await db('secure_form_drafts').where({ clinic_id: clinicId, scope_key: scopeKey }).delete()
    await db.destroy()
  })

  it('isolates drafts by user and live branch scope, expires them and deletes only the temporary row', async () => {
    const patientId = randomUUID(), idempotencyKey = randomUUID()
    await service.save(context(receptionId), 'APPOINTMENT_CREATE', scopeKey, { branchId, payload: { patient: { id: patientId }, branchId, date: '2026-11-07', time: '16:00', purpose: 'DENTAL_EXAM', duration: 30, step: 2, idempotencyKey } })

    await expect(service.get(context(receptionId), 'APPOINTMENT_CREATE', scopeKey)).resolves.toMatchObject({ branchId, payload: { patient: { id: patientId }, idempotencyKey } })
    await expect(service.get(context(ownerId), 'APPOINTMENT_CREATE', scopeKey)).resolves.toBeNull()
    await expect(service.get(context(receptionId, []), 'APPOINTMENT_CREATE', scopeKey)).resolves.toBeNull()

    await db('secure_form_drafts').where({ clinic_id: clinicId, user_id: receptionId, scope_key: scopeKey }).update({ expires_at: db.raw("now() - interval '1 second'") })
    await expect(service.get(context(receptionId), 'APPOINTMENT_CREATE', scopeKey)).resolves.toBeNull()
    expect(await db('secure_form_drafts').where({ clinic_id: clinicId, user_id: receptionId, scope_key: scopeKey }).first()).toBeUndefined()
  })

  it('never persists financial commands in the general form-draft store', async () => {
    await expect(service.save(context(receptionId), 'APPOINTMENT_CREATE', scopeKey, { branchId, payload: { paymentAmount: '100.00' } })).rejects.toMatchObject({ code: 'FORM_DRAFT_INVALID' })
    expect(await db('secure_form_drafts').where({ clinic_id: clinicId, user_id: receptionId, scope_key: scopeKey }).first()).toBeUndefined()
  })
})
