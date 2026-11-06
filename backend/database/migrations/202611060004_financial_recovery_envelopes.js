exports.up = async function up(knex) {
  await knex.schema.createTable('financial_recovery_envelopes', (table) => {
    table.uuid('id').primary()
    table.uuid('clinic_id').notNullable().references('id').inTable('clinics').onDelete('CASCADE')
    table.uuid('user_id').notNullable().references('id').inTable('users').onDelete('CASCADE')
    table.uuid('branch_id').notNullable().references('id').inTable('branches').onDelete('RESTRICT')
    table.string('resource_type', 30).notNullable()
    table.uuid('resource_id').notNullable()
    table.string('operation_type', 60).notNullable()
    table.string('scope_key', 64).notNullable()
    table.string('idempotency_key', 200).notNullable()
    table.smallint('canonical_version').notNullable()
    table.string('command_fingerprint', 64).notNullable()
    table.jsonb('command').notNullable()
    table.jsonb('context').notNullable().defaultTo('{}')
    table.jsonb('summary').notNullable().defaultTo('{}')
    table.string('status', 20).notNullable().defaultTo('OPEN')
    table.timestamp('expires_at', { useTz: true }).notNullable()
    table.timestamp('resolved_at', { useTz: true }).nullable()
    table.timestamps(true, true)
    table.unique(['clinic_id', 'user_id', 'resource_type', 'operation_type', 'idempotency_key'], { indexName: 'financial_recovery_command_uniq' })
    table.index(['clinic_id', 'user_id', 'status', 'created_at'], 'financial_recovery_owner_status_idx')
    table.index(['status', 'resolved_at'], 'financial_recovery_cleanup_idx')
  })
  await knex.raw("alter table financial_recovery_envelopes add constraint financial_recovery_resource_check check (resource_type in ('PATIENT', 'SUPPLIER'))")
  await knex.raw("alter table financial_recovery_envelopes add constraint financial_recovery_status_check check (status in ('OPEN', 'COMPLETED', 'DISCARDED'))")
  await knex.raw('create unique index financial_recovery_open_scope_uniq on financial_recovery_envelopes (clinic_id, user_id, scope_key) where status = \'OPEN\'')
}

exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists('financial_recovery_envelopes')
}
