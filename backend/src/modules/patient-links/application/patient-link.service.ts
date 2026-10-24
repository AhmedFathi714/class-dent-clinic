import { createHash, randomBytes } from 'node:crypto'
import { AppError } from '../../../shared/errors/appError'
import type { AuthContext } from '../../auth/auth.types'
import { KnexPatientLinkRepository } from '../infrastructure/knex-patient-link.repository'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const PURPOSES = ['APPOINTMENT_CONFIRMATION', 'APPOINTMENT_CHANGE_REQUEST', 'PATIENT_INTAKE', 'REVIEW_SUBMISSION', 'HOSTED_PAYMENT_REQUEST'] as const
type Purpose = typeof PURPOSES[number]

export class PatientLinkService {
  constructor(private readonly repository: KnexPatientLinkRepository, private readonly now = () => new Date()) {}

  async create(context: AuthContext, input: Record<string, unknown>) {
    this.require(context, 'patient_links.manage')
    if (process.env.PATIENT_LINKS_PREVIEW_ENABLED !== 'true') throw new AppError('Patient link distribution is disabled', 503, 'PATIENT_LINKS_DISABLED')
    const patientId = this.uuid(input.patientId, 'patientId')
    const purpose = this.oneOf(input.purpose, PURPOSES, 'purpose')
    if (purpose === 'HOSTED_PAYMENT_REQUEST') throw new AppError('Payment gateway is not configured', 503, 'PAYMENT_GATEWAY_NOT_CONFIGURED')
    const expiresAt = new Date(String(input.expiresAt ?? ''))
    if (!Number.isFinite(expiresAt.getTime()) || expiresAt <= this.now() || expiresAt.getTime() > this.now().getTime() + 7 * 86_400_000) throw this.invalid('expiresAt')
    const patient = await this.repository.patient(context.clinic.id, patientId)
    if (!patient || patient.status !== 'ACTIVE') throw new AppError('Patient was not found', 404, 'PATIENT_NOT_FOUND')

    let appointmentId: string | null = null
    let resourceVersion = 1
    {
      appointmentId = this.uuid(input.appointmentId, 'appointmentId')
      const appointment = await this.repository.appointment(context.clinic.id, appointmentId)
      if (!appointment || appointment.patient_id !== patientId || appointment.outcome) throw new AppError('Appointment is not actionable', 409, 'PATIENT_LINK_SOURCE_NOT_ACTIONABLE')
      if (!context.branches.some((branch) => branch.id === appointment.branch_id)) throw new AppError('Branch access is required', 403, 'AUTH_FORBIDDEN')
      if (purpose === 'REVIEW_SUBMISSION' && appointment.journey_state !== 'COMPLETED') throw new AppError('Review link requires completed checkout', 409, 'PATIENT_LINK_SOURCE_NOT_ACTIONABLE')
      if (purpose === 'PATIENT_INTAKE' && appointment.journey_state === 'COMPLETED') throw new AppError('Intake link is no longer actionable', 409, 'PATIENT_LINK_SOURCE_NOT_ACTIONABLE')
      resourceVersion = Number(appointment.version)
    }

    const token = randomBytes(32).toString('base64url')
    const tokenHash = this.hash(token)
    const row = await this.repository.create({ clinic_id: context.clinic.id, patient_id: patientId, appointment_id: appointmentId, purpose, resource_version: resourceVersion, token_hash: tokenHash, token_hint: token.slice(-8), expires_at: expiresAt, created_by: context.user.id })
    return { link: this.safe(row), token, previewPath: `/patient-action/${token}` }
  }

  async list(context: AuthContext, patientId: string) {
    this.require(context, 'patient_links.manage')
    return { items: (await this.repository.list(context.clinic.id, this.uuid(patientId, 'patientId'))).map((row) => this.safe(row)) }
  }

  async revoke(context: AuthContext, id: string) {
    this.require(context, 'patient_links.manage')
    const row = await this.repository.revoke(context.clinic.id, this.uuid(id, 'id'), context.user.id)
    if (!row) throw new AppError('Patient link was not found or is no longer active', 404, 'PATIENT_LINK_NOT_ACTIONABLE')
    return this.safe(row)
  }

  async preview(token: string) {
    const row = await this.repository.byHash(this.hashToken(token))
    this.assertActive(row)
    if (row.purpose === 'HOSTED_PAYMENT_REQUEST') throw new AppError('Payment gateway is not configured', 503, 'PAYMENT_GATEWAY_NOT_CONFIGURED')
    return { purpose: row.purpose, expiresAt: row.expires_at, patient: { displayName: row.patient_name }, appointment: row.appointment_id ? { plannedStartAt: row.planned_start_at, branchName: row.branch_name } : null }
  }

  async act(token: string, input: Record<string, unknown>) {
    const tokenHash = this.hashToken(token)
    return this.repository.transaction(async (repo) => {
      const link = await repo.lockByHash(tokenHash)
      this.assertActive(link)
      if (link.purpose === 'HOSTED_PAYMENT_REQUEST') throw new AppError('Payment gateway is not configured', 503, 'PAYMENT_GATEWAY_NOT_CONFIGURED')
      if (link.appointment_id) {
        const appointment = await repo.appointment(link.clinic_id, link.appointment_id)
        if (!appointment || appointment.outcome || Number(appointment.version) !== Number(link.resource_version)) throw new AppError('The linked appointment has changed', 409, 'PATIENT_LINK_SOURCE_STALE')
      }
      if (link.purpose === 'APPOINTMENT_CONFIRMATION') return repo.appointmentResponse(link, 'CONFIRMED_BY_PATIENT')
      if (link.purpose === 'APPOINTMENT_CHANGE_REQUEST') return repo.appointmentResponse(link, 'RESCHEDULE_REQUESTED')
      const payload = this.submission(link.purpose, input)
      return repo.submit(link, link.purpose, payload)
    })
  }

  private submission(purpose: Purpose, input: Record<string, unknown>) {
    const serialized = JSON.stringify(input)
    if (!serialized || serialized.length > 10_000 || Array.isArray(input)) throw this.invalid('submission')
    if (purpose === 'REVIEW_SUBMISSION') {
      const rating = Number(input.rating)
      if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw this.invalid('rating')
      return { rating, comment: this.optionalText(input.comment, 1000) }
    }
    if (purpose === 'PATIENT_INTAKE') return { complaint: this.optionalText(input.complaint, 2000), questionnaire: this.object(input.questionnaire, 'questionnaire') }
    throw this.invalid('purpose')
  }

  private assertActive(row: any) {
    if (!row || row.status !== 'ACTIVE') throw new AppError('Patient link is not actionable', 404, 'PATIENT_LINK_NOT_ACTIONABLE')
    if (new Date(row.expires_at).getTime() <= this.now().getTime()) throw new AppError('Patient link has expired', 410, 'PATIENT_LINK_EXPIRED')
  }
  private safe(row: any) { const { token_hash: _hash, metadata: _metadata, ...safe } = row; return safe }
  private hash(value: string) { return createHash('sha256').update(value).digest('hex') }
  private hashToken(value: unknown) { if (typeof value !== 'string' || value.length < 32 || value.length > 100) throw new AppError('Patient link is invalid', 404, 'PATIENT_LINK_NOT_ACTIONABLE'); return this.hash(value) }
  private require(context: AuthContext, permission: string) { if (!context.permissions.includes(permission)) throw new AppError('Permission is required', 403, 'AUTH_FORBIDDEN') }
  private uuid(value: unknown, field: string) { if (typeof value !== 'string' || !UUID.test(value)) throw this.invalid(field); return value }
  private oneOf<T extends string>(value: unknown, values: readonly T[], field: string): T { if (typeof value !== 'string' || !values.includes(value as T)) throw this.invalid(field); return value as T }
  private optionalText(value: unknown, max: number) { if (value == null || value === '') return null; if (typeof value !== 'string' || value.trim().length > max) throw this.invalid('text'); return value.trim() }
  private object(value: unknown, field: string) { if (!value || typeof value !== 'object' || Array.isArray(value)) throw this.invalid(field); return value as Record<string, unknown> }
  private invalid(field: string) { return new AppError('Invalid patient link input', 400, 'PATIENT_LINK_INVALID_INPUT', { field }) }
}
