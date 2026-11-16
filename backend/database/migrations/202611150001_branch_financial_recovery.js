exports.up = async function up(knex) {
  await knex.raw('alter table financial_recovery_envelopes drop constraint financial_recovery_resource_check')
  await knex.raw("alter table financial_recovery_envelopes add constraint financial_recovery_resource_check check (resource_type in ('PATIENT', 'SUPPLIER', 'BRANCH'))")
}

exports.down = async function down(knex) {
  const branchEnvelope = await knex('financial_recovery_envelopes').where({ resource_type: 'BRANCH' }).first('id')
  if (branchEnvelope) throw new Error('Cannot remove BRANCH financial recovery support while branch envelopes exist')
  await knex.raw('alter table financial_recovery_envelopes drop constraint financial_recovery_resource_check')
  await knex.raw("alter table financial_recovery_envelopes add constraint financial_recovery_resource_check check (resource_type in ('PATIENT', 'SUPPLIER'))")
}
