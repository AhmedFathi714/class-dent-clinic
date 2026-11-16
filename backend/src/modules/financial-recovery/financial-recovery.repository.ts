import type { Knex } from 'knex'
import { db } from '../../shared/database/knex'

type Connection = Knex | Knex.Transaction
type Row = Record<string, any>

export interface NewFinancialRecoveryEnvelope {
  id: string
  clinicId: string
  userId: string
  branchId: string
  resourceType: 'PATIENT' | 'SUPPLIER' | 'BRANCH'
  resourceId: string
  operationType: string
  scopeKey: string
  idempotencyKey: string
  canonicalVersion: number
  commandFingerprint: string
  command: Record<string, unknown>
  context: Record<string, unknown>
  summary: Record<string, unknown>
  expiresAt: Date
}

export class FinancialRecoveryRepository {
  constructor(private readonly connection: Connection = db) {}

  transaction<T>(work: (repository: FinancialRecoveryRepository) => Promise<T>): Promise<T> {
    if ('isTransaction' in this.connection && this.connection.isTransaction) return work(this)
    return (this.connection as Knex).transaction((trx) => work(new FinancialRecoveryRepository(trx)))
  }

  async createOrFind(input: NewFinancialRecoveryEnvelope) {
    const inserted = await this.connection('financial_recovery_envelopes').insert({
      id: input.id,
      clinic_id: input.clinicId,
      user_id: input.userId,
      branch_id: input.branchId,
      resource_type: input.resourceType,
      resource_id: input.resourceId,
      operation_type: input.operationType,
      scope_key: input.scopeKey,
      idempotency_key: input.idempotencyKey,
      canonical_version: input.canonicalVersion,
      command_fingerprint: input.commandFingerprint,
      command: JSON.stringify(input.command),
      context: JSON.stringify(input.context),
      summary: JSON.stringify(input.summary),
      expires_at: input.expiresAt,
    }).onConflict().ignore().returning('*')
    if (inserted[0]) return { created: true, row: inserted[0] as Row }
    const row = await this.connection('financial_recovery_envelopes')
      .where({ clinic_id: input.clinicId, user_id: input.userId })
      .andWhere((builder) => builder
        .where({ resource_type: input.resourceType, operation_type: input.operationType, idempotency_key: input.idempotencyKey })
        .orWhere({ scope_key: input.scopeKey, status: 'OPEN' }))
      .forUpdate()
      .first()
    return { created: false, row: row as Row | undefined }
  }

  findOwned(clinicId: string, userId: string, id: string) {
    return this.connection('financial_recovery_envelopes').where({ clinic_id: clinicId, user_id: userId, id }).first()
  }

  listOpen(clinicId: string, userId: string) {
    return this.connection('financial_recovery_envelopes')
      .where({ clinic_id: clinicId, user_id: userId, status: 'OPEN' })
      .orderBy('created_at', 'desc')
  }

  async resolve(clinicId: string, userId: string, id: string, status: 'COMPLETED' | 'DISCARDED', resolvedAt: Date) {
    const [row] = await this.connection('financial_recovery_envelopes')
      .where({ clinic_id: clinicId, user_id: userId, id, status: 'OPEN' })
      .update({ status, resolved_at: resolvedAt, updated_at: this.connection.fn.now() })
      .returning('*')
    return row ?? this.findOwned(clinicId, userId, id)
  }

  cleanupResolvedBefore(cutoff: Date) {
    return this.connection('financial_recovery_envelopes')
      .whereIn('status', ['COMPLETED', 'DISCARDED'])
      .where('resolved_at', '<', cutoff)
      .delete()
  }
}
