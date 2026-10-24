/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw("DROP INDEX IF EXISTS patients_clinic_phone_idx");
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.raw("CREATE INDEX IF NOT EXISTS patients_clinic_phone_idx ON patients (clinic_id, phone)");
};
