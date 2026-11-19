import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import type { AuthContext } from '../auth/auth.types'
import { FormDraftService } from './form-draft.service'

const context = (permissions = ['appointments.create']): AuthContext => ({
  user: { mustChangePassword: false, temporaryPasswordExpiresAt: null, id: randomUUID(), username: 'fixture', email: 'fixture@example.invalid', name: 'Fixture', initials: 'F', status: 'ACTIVE' },
  clinic: { id: randomUUID(), name: 'Fixture Clinic' },
  branches: [{ id: randomUUID(), name: 'Fixture Branch' }],
  roles: ['RECEPTION'],
  permissions,
})

describe('FormDraftService', () => {
  it('stores only an authenticated user-scoped appointment draft with a fixed expiry', async () => {
    const actor = context()
    const repository: any = {
      upsert: vi.fn(async (input) => ({ kind: input.kind, scope_key: input.scopeKey, branch_id: input.branchId, payload: input.payload, updated_at: new Date(), expires_at: input.expiresAt })),
    }
    const now = new Date('2026-11-06T10:00:00.000Z')
    const service = new FormDraftService(repository, () => now)

    const result = await service.save(actor, 'APPOINTMENT_CREATE', 'reception:new', {
      branchId: actor.branches[0].id,
      payload: { patient: { id: randomUUID() }, doctorId: randomUUID(), branchId: actor.branches[0].id, date: '2026-11-07', time: '16:00', purpose: 'DENTAL_EXAM', duration: 30, step: 2, idempotencyKey: randomUUID() },
    })

    expect(repository.upsert).toHaveBeenCalledWith(expect.objectContaining({ clinicId: actor.clinic.id, userId: actor.user.id, branchId: actor.branches[0].id }))
    expect(new Date(result.expiresAt).getTime()).toBe(now.getTime() + 24 * 60 * 60_000)
  })

  it('rejects branch leakage, unsupported kinds and financial command fields before persistence', async () => {
    const actor = context()
    const repository: any = { upsert: vi.fn() }
    const service = new FormDraftService(repository)

    await expect(service.save(actor, 'APPOINTMENT_CREATE', 'reception:new', { branchId: randomUUID(), payload: {} })).rejects.toMatchObject({ code: 'AUTH_FORBIDDEN' })
    await expect(service.save(actor, 'PAYMENT', 'patient:one', { payload: {} })).rejects.toMatchObject({ code: 'FORM_DRAFT_INVALID' })
    await expect(service.save(actor, 'APPOINTMENT_CREATE', 'reception:new', { payload: { paymentAmount: '100.00' } })).rejects.toMatchObject({ code: 'FORM_DRAFT_INVALID' })
    await expect(service.save(actor, 'APPOINTMENT_CREATE', 'reception:new', { payload: { patient: { password: 'must-not-persist' } } })).rejects.toMatchObject({ code: 'FORM_DRAFT_INVALID' })
    expect(repository.upsert).not.toHaveBeenCalled()
  })

  it('does not reveal a draft after its branch authorization is revoked', async () => {
    const actor = context()
    const repository: any = { find: vi.fn().mockResolvedValue({ kind: 'APPOINTMENT_CREATE', scope_key: 'reception:new', branch_id: randomUUID(), payload: {}, updated_at: new Date(), expires_at: new Date() }) }
    const service = new FormDraftService(repository)

    await expect(service.get(actor, 'APPOINTMENT_CREATE', 'reception:new')).resolves.toBeNull()
  })
})
