import type { Knex } from 'knex'
import { db } from '../../../shared/database/knex'

type Connection = Knex | Knex.Transaction
type Row = Record<string, any>

export class KnexPatientLinkRepository {
  constructor(private readonly connection: Connection = db) {}

  transaction<T>(work: (repository: KnexPatientLinkRepository) => Promise<T>): Promise<T> {
    if ('isTransaction' in this.connection && this.connection.isTransaction) return work(this)
    return (this.connection as Knex).transaction((trx) => work(new KnexPatientLinkRepository(trx)))
  }

  appointment(clinicId: string, appointmentId: string) {
    return this.connection('appointments as appointment')
      .select('appointment.*', 'patient.full_name as patient_name', 'branch.name as branch_name')
      .join('patients as patient', function joinPatient() {
        this.on('patient.id', '=', 'appointment.patient_id').andOn('patient.clinic_id', '=', 'appointment.clinic_id')
      })
      .join('branches as branch', function joinBranch() {
        this.on('branch.id', '=', 'appointment.branch_id').andOn('branch.clinic_id', '=', 'appointment.clinic_id')
      })
      .where({ 'appointment.clinic_id': clinicId, 'appointment.id': appointmentId })
      .first()
  }

  patient(clinicId: string, patientId: string) {
    return this.connection('patients').select('id', 'full_name', 'status').where({ clinic_id: clinicId, id: patientId }).first()
  }

  async create(input: Row) {
    const [row] = await this.connection('patient_action_links').insert(input).returning('*')
    await this.event(input.clinic_id, row.id, 'CREATED')
    await this.audit(input.clinic_id, input.created_by, 'PATIENT_ACTION_LINK_CREATED', row.id, {
      patientId: row.patient_id,
      appointmentId: row.appointment_id,
      purpose: row.purpose,
      resourceVersion: row.resource_version,
      expiresAt: row.expires_at,
    })
    return row
  }

  list(clinicId: string, patientId: string) {
    return this.connection('patient_action_links')
      .select('id', 'patient_id', 'appointment_id', 'purpose', 'resource_version', 'token_hint', 'status', 'expires_at', 'revoked_at', 'consumed_at', 'created_at')
      .where({ clinic_id: clinicId, patient_id: patientId })
      .orderBy('created_at', 'desc')
  }

  byHash(tokenHash: string) {
    return this.connection('patient_action_links as link')
      .select('link.*', 'patient.full_name as patient_name', 'appointment.planned_start_at', 'appointment.journey_state as appointment_status', 'appointment.outcome', 'appointment.version as appointment_version', 'branch.name as branch_name')
      .join('patients as patient', function joinPatient() {
        this.on('patient.id', '=', 'link.patient_id').andOn('patient.clinic_id', '=', 'link.clinic_id')
      })
      .leftJoin('appointments as appointment', function joinAppointment() {
        this.on('appointment.id', '=', 'link.appointment_id').andOn('appointment.clinic_id', '=', 'link.clinic_id')
      })
      .leftJoin('branches as branch', function joinBranch() {
        this.on('branch.id', '=', 'appointment.branch_id').andOn('branch.clinic_id', '=', 'appointment.clinic_id')
      })
      .where('link.token_hash', tokenHash)
      .first()
  }

  lockByHash(tokenHash: string) {
    return this.connection('patient_action_links').where({ token_hash: tokenHash }).forUpdate().first()
  }

  async revoke(clinicId: string, id: string, actor: string) {
    const [row] = await this.connection('patient_action_links')
      .where({ clinic_id: clinicId, id, status: 'ACTIVE' })
      .update({ status: 'REVOKED', revoked_at: this.connection.fn.now() })
      .returning('*')
    if (!row) return null
    await this.event(clinicId, id, 'REVOKED')
    await this.audit(clinicId, actor, 'PATIENT_ACTION_LINK_REVOKED', id, { purpose: row.purpose, patientId: row.patient_id })
    return row
  }

  async appointmentResponse(link: Row, status: 'CONFIRMED_BY_PATIENT' | 'RESCHEDULE_REQUESTED') {
    await this.connection('appointment_communications')
      .insert({ clinic_id: link.clinic_id, appointment_id: link.appointment_id, status, note: null, updated_by: null, source: 'PATIENT_LINK', patient_action_link_id: link.id })
      .onConflict('appointment_id')
      .merge({ status, note: null, updated_by: null, source: 'PATIENT_LINK', patient_action_link_id: link.id, updated_at: this.connection.fn.now() })
    return this.consume(link, status === 'CONFIRMED_BY_PATIENT' ? 'CONFIRMED' : 'CHANGE_REQUESTED')
  }

  async submit(link: Row, type: 'PATIENT_INTAKE' | 'REVIEW_SUBMISSION', payload: Row) {
    await this.connection('patient_action_link_submissions').insert({ clinic_id: link.clinic_id, link_id: link.id, submission_type: type, payload: JSON.stringify(payload) })
    return this.consume(link, type === 'PATIENT_INTAKE' ? 'INTAKE_SUBMITTED' : 'REVIEW_SUBMITTED')
  }

  private async consume(link: Row, action: string) {
    const [row] = await this.connection('patient_action_links').where({ id: link.id, clinic_id: link.clinic_id, status: 'ACTIVE' }).update({ status: 'USED', consumed_at: this.connection.fn.now() }).returning('*')
    if (!row) return null
    await this.event(link.clinic_id, link.id, action)
    await this.audit(link.clinic_id, null, `PATIENT_LINK_${action}`, link.id, { patientId: link.patient_id, appointmentId: link.appointment_id, purpose: link.purpose })
    return row
  }

  private event(clinicId: string, linkId: string, action: string) {
    return this.connection('patient_action_link_events').insert({ clinic_id: clinicId, link_id: linkId, action })
  }

  private audit(clinicId: string, actor: string | null, action: string, id: string, metadata: Row) {
    return this.connection('audit_logs').insert({ clinic_id: clinicId, actor_user_id: actor, action, entity_type: 'PATIENT_ACTION_LINK', entity_id: id, metadata: JSON.stringify(metadata) })
  }
}
