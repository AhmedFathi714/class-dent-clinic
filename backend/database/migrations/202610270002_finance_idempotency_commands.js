/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.schema.createTable("finance_idempotency_commands", (table) => {
    table.uuid("clinic_id").notNullable();
    table.string("operation_type", 80).notNullable();
    table.string("idempotency_key", 160).notNullable();
    table.smallint("canonical_version").notNullable();
    table.string("request_fingerprint", 64).notNullable();
    table.timestamp("created_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());

    table.foreign(["clinic_id"]).references(["id"]).inTable("clinics").onDelete("RESTRICT");
    table.primary(["clinic_id", "operation_type", "idempotency_key"], {
      constraintName: "finance_idempotency_commands_pkey",
    });
    table.check("canonical_version > 0", [], "finance_idempotency_commands_version_check");
    table.check("request_fingerprint ~ '^[a-f0-9]{64}$'", [], "finance_idempotency_commands_fingerprint_check");
  });
};

exports.down = async function down() {
  throw new Error(
    "Finance idempotency command history is irreversible and cannot be rolled back safely",
  );
};
