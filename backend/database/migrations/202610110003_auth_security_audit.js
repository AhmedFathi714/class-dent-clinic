/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.schema.createTable("security_audit_events", (table) => {
    table.uuid("id").primary().defaultTo(knex.raw("gen_random_uuid()"));
    table.uuid("clinic_id").notNullable().references("id").inTable("clinics").onDelete("CASCADE");
    table.uuid("actor_user_id").nullable().references("id").inTable("users").onDelete("SET NULL");
    table.uuid("target_user_id").nullable().references("id").inTable("users").onDelete("SET NULL");
    table.string("action", 100).notNullable();
    table.jsonb("metadata").notNullable().defaultTo("{}");
    table.timestamp("created_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.index(["clinic_id", "created_at"], "security_audit_clinic_created_idx");
    table.index(["target_user_id", "created_at"], "security_audit_target_created_idx");
    table.index(["action", "created_at"], "security_audit_action_created_idx");
  });
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists("security_audit_events");
};
