exports.up = async function up(knex) {
  await knex.schema.createTable('secure_form_drafts', (table) => {
    table.uuid('id').primary()
    table.uuid('clinic_id').notNullable().references('id').inTable('clinics').onDelete('CASCADE')
    table.uuid('user_id').notNullable().references('id').inTable('users').onDelete('CASCADE')
    table.uuid('branch_id').nullable().references('id').inTable('branches').onDelete('CASCADE')
    table.string('kind', 50).notNullable()
    table.string('scope_key', 180).notNullable()
    table.jsonb('payload').notNullable()
    table.timestamp('expires_at', { useTz: true }).notNullable()
    table.timestamps(true, true)
    table.unique(['clinic_id', 'user_id', 'kind', 'scope_key'], { indexName: 'secure_form_drafts_identity_uniq' })
    table.index(['clinic_id', 'user_id', 'expires_at'], 'secure_form_drafts_expiry_idx')
  })
  await knex.raw("alter table secure_form_drafts add constraint secure_form_drafts_kind_check check (kind in ('APPOINTMENT_CREATE', 'APPOINTMENT_RESCHEDULE', 'PATIENT_CREATE'))")
}

exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists('secure_form_drafts')
}
