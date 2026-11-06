import { randomUUID } from 'node:crypto'
import type { Knex } from 'knex'
import { db } from '../../shared/database/knex'

type Connection = Knex | Knex.Transaction

export class FormDraftRepository {
  constructor(private readonly connection: Connection = db) {}

  async find(clinicId: string, userId: string, kind: string, scopeKey: string) {
    await this.connection('secure_form_drafts').where({ clinic_id: clinicId, user_id: userId }).where('expires_at', '<=', this.connection.fn.now()).delete()
    return this.connection('secure_form_drafts').where({ clinic_id: clinicId, user_id: userId, kind, scope_key: scopeKey }).first()
  }

  async upsert(input: { clinicId: string; userId: string; branchId: string | null; kind: string; scopeKey: string; payload: Record<string, unknown>; expiresAt: Date }) {
    const [row] = await this.connection('secure_form_drafts')
      .insert({ id: randomUUID(), clinic_id: input.clinicId, user_id: input.userId, branch_id: input.branchId, kind: input.kind, scope_key: input.scopeKey, payload: JSON.stringify(input.payload), expires_at: input.expiresAt })
      .onConflict(['clinic_id', 'user_id', 'kind', 'scope_key'])
      .merge({ branch_id: input.branchId, payload: JSON.stringify(input.payload), expires_at: input.expiresAt, updated_at: this.connection.fn.now() })
      .returning('*')
    return row
  }

  remove(clinicId: string, userId: string, kind: string, scopeKey: string) {
    return this.connection('secure_form_drafts').where({ clinic_id: clinicId, user_id: userId, kind, scope_key: scopeKey }).delete()
  }
}
