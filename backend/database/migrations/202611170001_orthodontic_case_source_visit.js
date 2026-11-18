/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    ALTER TABLE orthodontic_cases
      ADD COLUMN source_visit_id uuid,
      ADD CONSTRAINT orthodontic_cases_source_visit_fk
        FOREIGN KEY (clinic_id, source_visit_id) REFERENCES visits(clinic_id, id) ON DELETE RESTRICT;
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  // Take the ALTER lock before checking so a concurrent writer cannot add provenance between them.
  await knex.raw('LOCK TABLE orthodontic_cases IN ACCESS EXCLUSIVE MODE');
  const linkedCase = await knex('orthodontic_cases').whereNotNull('source_visit_id').first('id');
  if (linkedCase) throw new Error('Cannot remove recorded orthodontic case source visits');
  await knex.schema.alterTable('orthodontic_cases', (table) => table.dropColumn('source_visit_id'));
};
