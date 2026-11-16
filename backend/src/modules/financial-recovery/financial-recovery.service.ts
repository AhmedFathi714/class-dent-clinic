import { createHash } from 'node:crypto'
import { AppError } from '../../shared/errors/appError'
import type { AuthContext } from '../auth/auth.types'
import { FinancialRecoveryRepository } from './financial-recovery.repository'

export type FinancialRecoveryResourceType = 'PATIENT' | 'SUPPLIER' | 'BRANCH'
export type FinancialRecoveryStatus = 'OPEN' | 'COMPLETED' | 'DISCARDED'

export interface PreparedFinancialRecoveryCommand {
  resourceType: FinancialRecoveryResourceType
  resourceId: string
  branchId: string
  operationType: string
  idempotencyKey: string
  canonicalVersion: number
  commandFingerprint: string
  context?: Record<string, unknown>
  summary: Record<string, unknown>
}

export interface FinancialRecoveryCommandAdapter {
  prepare(context: AuthContext, input: Record<string, unknown>): Promise<PreparedFinancialRecoveryCommand>
  execute(context: AuthContext, input: Record<string, unknown>): Promise<Record<string, unknown>>
  verify(context: AuthContext, input: Record<string, unknown>): Promise<Record<string, unknown>>
}

const TTL_MS = 24 * 60 * 60_000
const RESOLVED_RETENTION_MS = 90 * 24 * 60 * 60_000
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export class FinancialRecoveryService {
  constructor(
    private readonly repository: FinancialRecoveryRepository,
    private readonly adapters: Partial<Record<FinancialRecoveryResourceType, FinancialRecoveryCommandAdapter>>,
    private readonly now = () => new Date(),
  ) {}

  async create(context: AuthContext, input: Record<string, unknown>) {
    const id = String(input.recoveryId ?? '')
    if (!UUID.test(id)) throw this.invalid('Invalid financial recovery identifier')
    const adapter = this.adapter(input.resourceType)
    const prepared = await adapter.prepare(context, input)
    const command = this.command(input.command)
    if (prepared.resourceType !== input.resourceType || prepared.operationType !== input.operationType)
      throw this.invalid('Financial recovery identity does not match the canonical command')
    const scopeKey = this.scopeKey(context, prepared)
    const expiresAt = new Date(this.now().getTime() + TTL_MS)
    await this.repository.cleanupResolvedBefore(new Date(this.now().getTime() - RESOLVED_RETENTION_MS))
    const result = await this.repository.transaction((repo) => repo.createOrFind({
      id,
      clinicId: context.clinic.id,
      userId: context.user.id,
      branchId: prepared.branchId,
      resourceType: prepared.resourceType,
      resourceId: prepared.resourceId,
      operationType: prepared.operationType,
      scopeKey,
      idempotencyKey: prepared.idempotencyKey,
      canonicalVersion: prepared.canonicalVersion,
      commandFingerprint: prepared.commandFingerprint,
      command,
      context: prepared.context ?? {},
      summary: prepared.summary,
      expiresAt,
    }))
    if (!result.row || !this.sameIntent(result.row, prepared, scopeKey))
      throw new AppError('A different unresolved financial command already exists', 409, 'FINANCIAL_RECOVERY_CONFLICT')
    return this.project(result.row)
  }

  async list(context: AuthContext) {
    const rows = await this.repository.listOpen(context.clinic.id, context.user.id)
    const visible = []
    for (const row of rows) {
      try {
        await this.revalidate(context, row)
        visible.push(this.project(row))
      } catch (error) {
        if (!(error instanceof AppError) || ![401, 403, 404].includes(error.statusCode)) throw error
      }
    }
    return visible
  }

  async get(context: AuthContext, idValue: string) {
    const row = await this.owned(context, idValue)
    await this.revalidate(context, row)
    return this.project(row)
  }

  async execute(context: AuthContext, idValue: string) {
    const row = await this.owned(context, idValue)
    const adapter = await this.revalidate(context, row)
    if (row.status === 'COMPLETED') return this.verify(context, idValue)
    if (row.status !== 'OPEN') throw new AppError('Financial recovery is no longer available', 409, 'FINANCIAL_RECOVERY_CLOSED')
    if (this.expired(row)) throw new AppError('Financial recovery has expired and must be verified', 410, 'FINANCIAL_RECOVERY_EXPIRED')
    try {
      const result = await adapter.execute(context, this.adapterInput(row))
      await this.repository.resolve(context.clinic.id, context.user.id, row.id, 'COMPLETED', this.now())
      return { envelope: this.project({ ...row, status: 'COMPLETED', resolved_at: this.now() }), outcome: result }
    } catch (error) {
      if (error instanceof AppError && [400, 409, 422].includes(error.statusCode) && error.code !== 'IDEMPOTENCY_KEY_REUSE')
        await this.repository.resolve(context.clinic.id, context.user.id, row.id, 'DISCARDED', this.now())
      throw error
    }
  }

  async verify(context: AuthContext, idValue: string) {
    const row = await this.owned(context, idValue)
    const adapter = await this.revalidate(context, row)
    const outcome = await adapter.verify(context, this.adapterInput(row))
    if (outcome.status === 'RECORDED' || outcome.status === 'COMMITTED')
      await this.repository.resolve(context.clinic.id, context.user.id, row.id, 'COMPLETED', this.now())
    return { envelope: this.project(row), outcome }
  }

  private adapter(value: unknown) {
    if (value !== 'PATIENT' && value !== 'SUPPLIER' && value !== 'BRANCH') throw this.invalid('Invalid financial recovery resource')
    const adapter = this.adapters[value]
    if (!adapter) throw this.invalid('Unsupported financial recovery resource')
    return adapter
  }

  private async owned(context: AuthContext, idValue: string) {
    const id = String(idValue)
    if (!UUID.test(id)) throw this.notFound()
    const row = await this.repository.findOwned(context.clinic.id, context.user.id, id)
    if (!row) throw this.notFound()
    return row
  }

  private async revalidate(context: AuthContext, row: Record<string, any>) {
    const adapter = this.adapter(row.resource_type)
    const prepared = await adapter.prepare(context, this.adapterInput(row))
    if (!this.sameIntent(row, prepared, row.scope_key))
      throw new AppError('Financial recovery command no longer matches its canonical intent', 409, 'FINANCIAL_RECOVERY_FINGERPRINT_MISMATCH')
    return adapter
  }

  private adapterInput(row: Record<string, any>) {
    return {
      resourceType: row.resource_type,
      resourceId: row.resource_id,
      operationType: row.operation_type,
      command: this.json(row.command),
      context: this.json(row.context),
    }
  }

  private sameIntent(row: Record<string, any>, prepared: PreparedFinancialRecoveryCommand, scopeKey: string) {
    return row.resource_type === prepared.resourceType
      && row.resource_id === prepared.resourceId
      && row.branch_id === prepared.branchId
      && row.operation_type === prepared.operationType
      && row.scope_key === scopeKey
      && row.idempotency_key === prepared.idempotencyKey
      && Number(row.canonical_version) === prepared.canonicalVersion
      && row.command_fingerprint === prepared.commandFingerprint
  }

  private project(row: Record<string, any>) {
    return {
      id: row.id,
      resourceType: row.resource_type,
      resourceId: row.resource_id,
      branchId: row.branch_id,
      operationType: row.operation_type,
      context: this.json(row.context),
      summary: this.json(row.summary),
      status: row.status as FinancialRecoveryStatus,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      expired: this.expired(row),
    }
  }

  private scopeKey(context: AuthContext, prepared: PreparedFinancialRecoveryCommand) {
    return createHash('sha256').update(JSON.stringify({
      clinicId: context.clinic.id,
      userId: context.user.id,
      resourceType: prepared.resourceType,
      resourceId: prepared.resourceId,
      branchId: prepared.branchId,
      operationType: prepared.operationType,
      context: prepared.context ?? {},
    })).digest('hex')
  }

  private expired(row: Record<string, any>) {
    return new Date(row.expires_at).getTime() <= this.now().getTime()
  }

  private command(value: unknown) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw this.invalid('Invalid financial recovery command')
    const serialized = JSON.stringify(value)
    if (serialized.length > 30_000) throw new AppError('Financial recovery command is too large', 413, 'FINANCIAL_RECOVERY_TOO_LARGE')
    return value as Record<string, unknown>
  }

  private json(value: unknown) {
    return typeof value === 'string' ? JSON.parse(value) : (value ?? {})
  }

  private invalid(message: string) { return new AppError(message, 400, 'FINANCIAL_RECOVERY_INVALID') }
  private notFound() { return new AppError('Financial recovery not found', 404, 'FINANCIAL_RECOVERY_NOT_FOUND') }
}
