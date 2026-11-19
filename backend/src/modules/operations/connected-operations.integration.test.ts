import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { db } from '../../shared/database/knex'
import type { AuthContext } from '../auth/auth.types'
import { createJourneyModule } from '../journey/journey.factory'
import { CommunicationService } from '../communications/application/communication.service'
import { DisabledMessageProvider } from '../communications/infrastructure/disabled-message-provider'
import { KnexCommunicationRepository } from '../communications/infrastructure/knex-communication.repository'
import { LaboratoryService } from '../laboratory/application/laboratory.service'
import { KnexLaboratoryRepository } from '../laboratory/infrastructure/knex-laboratory.repository'
import { PatientLinkService } from '../patient-links/application/patient-link.service'
import { KnexPatientLinkRepository } from '../patient-links/infrastructure/knex-patient-link.repository'
import { WaitlistService } from '../waitlist/application/waitlist.service'
import { KnexWaitlistRepository } from '../waitlist/infrastructure/knex-waitlist.repository'
import { KnexOperationsRepository } from './infrastructure/knex-operations.repository'
import { OperationsService } from './application/operations.service'

const enabled = process.env.RUN_DB_INTEGRATION === 'true'
const { assertSafeTestDatabase } = require('../../../scripts/test-database-guard') as { assertSafeTestDatabase: () => string }
if (enabled) assertSafeTestDatabase()

describe.skipIf(!enabled)('Connected operations PostgreSQL integration', () => {
  const now = new Date('2026-10-17T09:00:00.000Z')
  let clinicId = '', branchId = '', ownerId = '', doctorId = '', doctorEmployeeId = '', patientId = '', appointmentId = '', supplierId = ''
  const permissions = ['operations.work.view', 'operations.work.snooze', 'communications.view', 'communications.create', 'communications.reconcile', 'communications.preferences.manage', 'waitlist.view', 'waitlist.manage', 'waitlist.contact', 'laboratory.view', 'laboratory.manage', 'laboratory.review', 'patient_links.manage', 'appointments.view', 'appointments.create']
  const context = (): AuthContext => ({ user: { mustChangePassword: false, temporaryPasswordExpiresAt: null, id: ownerId, username: 'owner', email: 'owner@example.invalid', name: 'Synthetic Owner', initials: 'SO', status: 'ACTIVE' }, clinic: { id: clinicId, name: 'Class Dent' }, branches: [{ id: branchId, name: 'Synthetic Operations' }], roles: ['OWNER'], permissions })

  beforeAll(async () => {
    clinicId = (await db('clinics').where({ code: 'CLASS_DENT' }).first()).id
    ownerId = (await db('users').where({ clinic_id: clinicId, username: 'owner' }).first()).id
    const doctor = await db('doctor_profiles').where({ clinic_id: clinicId, status: 'ACTIVE' }).first()
    doctorId = doctor.id
    doctorEmployeeId = doctor.employee_id
    branchId = randomUUID()
    await db('branches').insert({ id: branchId, clinic_id: clinicId, name: 'Synthetic Operations', code: `OPS_${randomUUID().slice(0, 8)}`, is_active: true })
    await db('user_branches').insert({ clinic_id: clinicId, user_id: ownerId, branch_id: branchId })
    await db('employee_branches').insert({ clinic_id: clinicId, employee_id: doctorEmployeeId, branch_id: branchId })
    await db('doctor_schedule_exceptions').insert({ clinic_id: clinicId, doctor_id: doctorId, branch_id: branchId, exception_type: 'AVAILABLE_OVERRIDE', starts_at: new Date('2026-10-19T08:00:00.000Z'), ends_at: new Date('2026-10-19T12:00:00.000Z'), status: 'ACTIVE', version: 1, reason: 'Synthetic waitlist concurrency window', created_by: ownerId })
    patientId = randomUUID()
    await db('patients').insert({ id: patientId, clinic_id: clinicId, file_number: `OPS-${randomUUID().slice(0, 8)}`, full_name: 'Synthetic Operations Patient', phone: '01000000881', normalized_phone: '201000000881', status: 'ACTIVE', created_by: ownerId, updated_by: ownerId })
    supplierId = randomUUID()
    await db('suppliers').insert({ id: supplierId, clinic_id: clinicId, name: 'Synthetic Laboratory', status: 'ACTIVE' })
    appointmentId = randomUUID()
    await db('appointments').insert({ id: appointmentId, clinic_id: clinicId, branch_id: branchId, patient_id: patientId, doctor_id: doctorId, planned_start_at: new Date('2026-10-18T09:00:00.000Z'), planned_end_at: new Date('2026-10-18T09:15:00.000Z'), planned_duration_minutes: 15, source: 'CALL_CENTER', purpose: 'GENERAL_FOLLOW_UP', journey_state: 'NOT_STARTED', version: 1, idempotency_key: `ops-${appointmentId}`, created_by: ownerId })
  })

  afterAll(async () => { await db.destroy() })

  it('preserves patient consent while containing automated outbound job creation', async () => {
    const service = new CommunicationService(new KnexCommunicationRepository(db), new DisabledMessageProvider(), () => now)
    const before = Number((await db('outbound_message_jobs').count({ count: '*' }).first())?.count ?? 0)
    await expect(service.create(context(), { sourceType: 'APPOINTMENT', sourceId: appointmentId, sourceVersion: '1', channel: 'WHATSAPP', templateCode: 'APPOINTMENT_REMINDER_24H', scheduledFor: now.toISOString(), idempotencyKey: 'ops-message-no-consent' })).rejects.toMatchObject({ code: 'AUTOMATED_COMMUNICATIONS_DEFERRED', statusCode: 410 })
    await service.setPreference(context(), patientId, { channel: 'WHATSAPP', status: 'OPTED_IN', source: 'Synthetic explicit consent' })
    await expect(service.create(context(), { sourceType: 'APPOINTMENT', sourceId: appointmentId, sourceVersion: '1', channel: 'WHATSAPP', templateCode: 'APPOINTMENT_REMINDER_24H', scheduledFor: now.toISOString(), idempotencyKey: 'ops-message-consented' })).rejects.toMatchObject({ code: 'AUTOMATED_COMMUNICATIONS_DEFERRED', statusCode: 410 })
    expect(await db('patient_communication_preferences').where({ patient_id: patientId, channel: 'WHATSAPP' }).first()).toMatchObject({ consent_status: 'OPTED_IN' })
    expect(Number((await db('outbound_message_jobs').count({ count: '*' }).first())?.count ?? 0)).toBe(before)
  })

  it('keeps waitlist offers explicit and does not cancel the current appointment', async () => {
    const journey = createJourneyModule()
    const service = new WaitlistService(new KnexWaitlistRepository(db), journey, () => now)
    const row = await service.create(context(), { branchId, patientId, purpose: 'GENERAL_FOLLOW_UP', durationMinutes: 15, requiredDoctorId: doctorId, currentAppointmentId: appointmentId, desiredFrom: '2026-10-18', desiredTo: '2026-10-30', eligibleWeekdays: [], eligibleTimePeriods: [], idempotencyKey: 'ops-waitlist' }) as any
    expect(Number(row.duration_minutes)).toBe(10)
    const offered = await service.offer(context(), row.id, { expectedVersion: row.version, offeredStartAt: '2026-10-19T09:00:00.000Z', offerExpiresAt: '2026-10-17T10:00:00.000Z', note: 'Synthetic offer' }) as any
    expect(offered.status).toBe('OFFERED')
    expect((await db('appointments').where({ id: appointmentId }).first()).outcome).toBeNull()
    const booking = { branchId, patientId, doctorId, startsLocal: '2026-10-19T12:00', source: 'CALL_CENTER', purpose: 'GENERAL_FOLLOW_UP', waitlistRequestId: row.id, patientAgreed: true }
    const attempts = await Promise.allSettled([
      journey.createAppointment(context(), { ...booking, idempotencyKey: 'ops-waitlist-booking-a' }),
      journey.createAppointment(context(), { ...booking, idempotencyKey: 'ops-waitlist-booking-b' }),
    ])
    if (!attempts.some((attempt) => attempt.status === 'fulfilled')) {
      throw new Error(`No waitlist booking succeeded: ${attempts.map((attempt) => attempt.status === 'rejected' ? attempt.reason?.code ?? attempt.reason?.message : 'fulfilled').join(', ')}`)
    }
    expect(attempts.filter((attempt) => attempt.status === 'fulfilled')).toHaveLength(1)
    expect(attempts.filter((attempt) => attempt.status === 'rejected')).toHaveLength(1)
    const fulfilled = attempts.find((attempt): attempt is PromiseFulfilledResult<any> => attempt.status === 'fulfilled')
    expect(await db('appointment_waitlist_requests').where({ id: row.id }).first()).toMatchObject({ status: 'BOOKED', booked_appointment_id: fulfilled?.value.id })
    expect(await db('appointments').where({ patient_id: patientId, planned_start_at: new Date('2026-10-19T09:00:00.000Z') }).count({ count: '*' }).first()).toMatchObject({ count: '1' })
    expect((await db('appointments').where({ id: appointmentId }).first()).outcome).toBeNull()
  })

  it('separates laboratory receipt from acceptance, finance, and stock', async () => {
    const service = new LaboratoryService(new KnexLaboratoryRepository(db))
    const before = {
      charges: Number((await db('charges').count({ count: '*' }).first())?.count),
      invoices: Number((await db('supplier_invoices').count({ count: '*' }).first())?.count),
      movements: Number((await db('stock_movements').count({ count: '*' }).first())?.count),
    }
    let row: any = await service.create(context(), { branchId, patientId, doctorId, laboratoryId: supplierId, workDescription: 'Synthetic crown', idempotencyKey: 'ops-laboratory' })
    for (const toStatus of ['REQUESTED', 'SENT', 'RECEIVED'] as const) row = await service.transition(context(), row.id, { expectedVersion: row.version, toStatus })
    expect(row.status).toBe('RECEIVED')
    expect(await db('laboratory_work_orders').where({ id: row.id }).first()).toMatchObject({ status: 'RECEIVED', expected_date: null })
    expect(Number((await db('charges').count({ count: '*' }).first())?.count)).toBe(before.charges)
    expect(Number((await db('supplier_invoices').count({ count: '*' }).first())?.count)).toBe(before.invoices)
    expect(Number((await db('stock_movements').count({ count: '*' }).first())?.count)).toBe(before.movements)
    const operational = await new OperationsService(new KnexOperationsRepository(db), () => now).list(context())
    expect(JSON.stringify(operational)).not.toContain('LAB_WORK_ORDER:')
    expect(JSON.stringify(operational)).not.toContain('/laboratory')
  })

  it('makes GET preview non-mutating and consumes a current appointment link only on POST action', async () => {
    const previous = process.env.PATIENT_LINKS_PREVIEW_ENABLED
    process.env.PATIENT_LINKS_PREVIEW_ENABLED = 'true'
    try {
      const service = new PatientLinkService(new KnexPatientLinkRepository(db), () => now)
      const created = await service.create(context(), { patientId, appointmentId, purpose: 'APPOINTMENT_CONFIRMATION', expiresAt: '2026-10-18T09:00:00.000Z' }) as any
      const before = await db('patient_action_links').where({ id: created.link.id }).first()
      await service.preview(created.token)
      const afterPreview = await db('patient_action_links').where({ id: created.link.id }).first()
      expect(afterPreview).toMatchObject({ status: before.status, consumed_at: before.consumed_at })
      await service.act(created.token, {})
      expect(await db('patient_action_links').where({ id: created.link.id }).first()).toMatchObject({ status: 'USED' })
      expect(await db('appointment_communications').where({ appointment_id: appointmentId }).first()).toMatchObject({ status: 'CONFIRMED_BY_PATIENT', source: 'PATIENT_LINK', updated_by: null })
    } finally {
      if (previous === undefined) delete process.env.PATIENT_LINKS_PREVIEW_ENABLED
      else process.env.PATIENT_LINKS_PREVIEW_ENABLED = previous
    }
  })

  it('does not project deferred automated communication work', async () => {
    const service = new OperationsService(new KnexOperationsRepository(db), () => now)
    const result = await service.list(context())
    const blocked = result.items.filter((item) => item.sourceType === 'MESSAGE_FAILURE')
    expect(blocked).toEqual([])
  })
})
