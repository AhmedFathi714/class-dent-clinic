/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw("ALTER TABLE patients ALTER COLUMN file_number DROP NOT NULL");

  await knex.schema.alterTable("patients", (table) => {
    table.timestamp("file_number_issued_at", { useTz: true }).nullable();
    table.uuid("file_number_issued_by").nullable();
  });

  await knex.raw(`
    ALTER TABLE patients
      ADD CONSTRAINT patients_file_number_issued_by_fk
      FOREIGN KEY (clinic_id, file_number_issued_by)
      REFERENCES users(clinic_id, id)
      ON DELETE RESTRICT
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  const [{ count }] = await knex("patients").whereNull("file_number").count("id as count");
  if (Number(count) > 0) {
    throw new Error("Cannot restore patients.file_number NOT NULL while unissued registrations exist");
  }

  await knex.schema.alterTable("patients", (table) => {
    table.dropForeign(["clinic_id", "file_number_issued_by"], "patients_file_number_issued_by_fk");
    table.dropColumn("file_number_issued_by");
    table.dropColumn("file_number_issued_at");
  });
  await knex.raw("ALTER TABLE patients ALTER COLUMN file_number SET NOT NULL");
};
