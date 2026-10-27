/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.schema.createTable("patient_registration_origins", (table) => {
    table.uuid("id").primary().defaultTo(knex.raw("gen_random_uuid()"));
    table.uuid("clinic_id").notNullable();
    table.uuid("patient_id").notNullable();
    table.uuid("branch_id").notNullable();
    table.uuid("registered_by").notNullable();
    table.string("idempotency_key", 120).notNullable();
    table.timestamp("registered_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());

    table.foreign(["clinic_id"]).references(["id"]).inTable("clinics").onDelete("RESTRICT");
    table.foreign(["clinic_id", "patient_id"]).references(["clinic_id", "id"]).inTable("patients").onDelete("RESTRICT");
    table.foreign(["clinic_id", "branch_id"]).references(["clinic_id", "id"]).inTable("branches").onDelete("RESTRICT");
    table.foreign(["clinic_id", "registered_by"]).references(["clinic_id", "id"]).inTable("users").onDelete("RESTRICT");
    table.unique(["clinic_id", "patient_id"], { indexName: "patient_registration_origins_patient_unique" });
    table.unique(["clinic_id", "registered_by", "idempotency_key"], { indexName: "patient_registration_origins_idempotency_unique" });
    table.index(["clinic_id", "branch_id", "patient_id"], "patient_registration_origins_branch_patient_idx");
  });
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists("patient_registration_origins");
};
