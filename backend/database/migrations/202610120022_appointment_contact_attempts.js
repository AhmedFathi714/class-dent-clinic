/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    ALTER TABLE contact_attempts ADD COLUMN appointment_id uuid;
    ALTER TABLE contact_attempts
      ADD CONSTRAINT contact_attempts_appointment_fk
      FOREIGN KEY (clinic_id, appointment_id)
      REFERENCES appointments(clinic_id, id)
      ON DELETE RESTRICT;
    CREATE INDEX contact_attempts_appointment_idx
      ON contact_attempts (clinic_id, appointment_id, occurred_at DESC)
      WHERE appointment_id IS NOT NULL;
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.raw(`
    DROP INDEX contact_attempts_appointment_idx;
    ALTER TABLE contact_attempts DROP CONSTRAINT contact_attempts_appointment_fk;
    ALTER TABLE contact_attempts DROP COLUMN appointment_id;
  `);
};
