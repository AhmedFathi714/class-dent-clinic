import { AppError } from '../../shared/errors/appError'
import type { AuthContext } from '../auth/auth.types'
import { FormDraftRepository } from './form-draft.repository'

const KINDS = ['APPOINTMENT_CREATE', 'APPOINTMENT_RESCHEDULE', 'PATIENT_CREATE'] as const
type DraftKind = typeof KINDS[number]
const PERMISSIONS: Record<DraftKind, string> = {
  APPOINTMENT_CREATE: 'appointments.create',
  APPOINTMENT_RESCHEDULE: 'appointments.reschedule',
  PATIENT_CREATE: 'patients.create',
}
const SCOPE_KEY = /^[a-zA-Z0-9:_-]{1,180}$/
const TTL_MS = 24 * 60 * 60_000

export class FormDraftService {
  constructor(private readonly repository = new FormDraftRepository(), private readonly now = () => new Date()) {}

  async get(context: AuthContext, kindValue: string, scopeKey: string) {
    const kind = this.authorize(context, kindValue, scopeKey)
    const row = await this.repository.find(context.clinic.id, context.user.id, kind, scopeKey)
    if (!row || (row.branch_id && !context.branches.some((branch) => branch.id === row.branch_id))) return null
    return this.project(row)
  }

  async save(context: AuthContext, kindValue: string, scopeKey: string, input: Record<string, unknown>) {
    const kind = this.authorize(context, kindValue, scopeKey)
    const branchId = input.branchId === null || input.branchId === undefined ? null : String(input.branchId)
    if (branchId && !context.branches.some((branch) => branch.id === branchId)) throw new AppError('Branch access is required', 403, 'AUTH_FORBIDDEN')
    if (!input.payload || typeof input.payload !== 'object' || Array.isArray(input.payload)) throw new AppError('Invalid draft payload', 400, 'FORM_DRAFT_INVALID')
    const payload = input.payload as Record<string, unknown>
    const serialized = JSON.stringify(payload)
    if (serialized.length > 20_000) throw new AppError('Draft payload is too large', 413, 'FORM_DRAFT_TOO_LARGE')
    this.validatePayload(kind, payload)
    const rawPayloadBranchId = kind === 'PATIENT_CREATE' ? payload.registrationBranchId : payload.branchId
    const payloadBranchId = rawPayloadBranchId === '' ? null : rawPayloadBranchId
    if (payloadBranchId !== undefined && payloadBranchId !== branchId) throw new AppError('Draft branch scope does not match its payload', 400, 'FORM_DRAFT_INVALID')
    return this.project(await this.repository.upsert({ clinicId: context.clinic.id, userId: context.user.id, branchId, kind, scopeKey, payload, expiresAt: new Date(this.now().getTime() + TTL_MS) }))
  }

  async remove(context: AuthContext, kindValue: string, scopeKey: string) {
    const kind = this.authorize(context, kindValue, scopeKey)
    await this.repository.remove(context.clinic.id, context.user.id, kind, scopeKey)
    return { removed: true }
  }

  private authorize(context: AuthContext, kindValue: string, scopeKey: string): DraftKind {
    if (!KINDS.includes(kindValue as DraftKind) || !SCOPE_KEY.test(scopeKey)) throw new AppError('Invalid draft identity', 400, 'FORM_DRAFT_INVALID')
    const kind = kindValue as DraftKind
    if (!context.permissions.includes(PERMISSIONS[kind])) throw new AppError('Permission is required', 403, 'AUTH_FORBIDDEN')
    return kind
  }

  private validatePayload(kind: DraftKind, payload: Record<string, unknown>) {
    const forbidden = ['amount', 'payment', 'refund', 'approval', 'card', 'accessToken', 'password']
    const containsForbiddenKey = (value: unknown): boolean => {
      if (Array.isArray(value)) return value.some(containsForbiddenKey)
      if (!value || typeof value !== 'object') return false
      return Object.entries(value as Record<string, unknown>).some(([key, nested]) => forbidden.some((field) => key.toLowerCase().includes(field.toLowerCase())) || containsForbiddenKey(nested))
    }
    if (containsForbiddenKey(payload)) throw new AppError('Financial or credential data is not allowed in form drafts', 400, 'FORM_DRAFT_INVALID')
    const allowed = kind === 'PATIENT_CREATE'
      ? ['form', 'registrationBranchId', 'idempotencyKey']
      : ['patient', 'doctorId', 'branchId', 'date', 'time', 'purpose', 'duration', 'reason', 'step', 'serviceId', 'allowAnother', 'idempotencyKey']
    if (Object.keys(payload).some((key) => !allowed.includes(key))) throw new AppError('Unsupported draft fields', 400, 'FORM_DRAFT_INVALID')
  }

  private project(row: Record<string, any>) {
    return { kind: row.kind, scopeKey: row.scope_key, branchId: row.branch_id, payload: typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload, updatedAt: row.updated_at, expiresAt: row.expires_at }
  }
}
