exports.up = async function up(knex) {
  await knex.schema.alterTable("treatment_plan_items", (table) => {
    table.specificType("tooth_number", "smallint").nullable();
    table.specificType("surfaces", "text[]").notNullable().defaultTo(knex.raw("'{}'::text[]"));
    table.string("priority", 20).notNullable().defaultTo("NORMAL");
    table.decimal("estimated_cost", 12, 2).nullable();
    table.string("approval_status", 20).notNullable().defaultTo("PENDING");
    table.string("execution_status", 20).notNullable().defaultTo("PLANNED");
  });
  await knex.raw(`
    ALTER TABLE treatment_plan_items
      ADD CONSTRAINT treatment_plan_items_tooth_check CHECK (tooth_number IS NULL OR tooth_number BETWEEN 1 AND 32),
      ADD CONSTRAINT treatment_plan_items_priority_check CHECK (priority IN ('LOW','NORMAL','HIGH','URGENT')),
      ADD CONSTRAINT treatment_plan_items_estimated_cost_check CHECK (estimated_cost IS NULL OR estimated_cost >= 0),
      ADD CONSTRAINT treatment_plan_items_approval_check CHECK (approval_status IN ('PENDING','APPROVED','DECLINED')),
      ADD CONSTRAINT treatment_plan_items_execution_check CHECK (execution_status IN ('PLANNED','IN_PROGRESS','COMPLETED','SKIPPED'));
  `);
};

exports.down = async function down(knex) {
  await knex.raw(`
    ALTER TABLE treatment_plan_items
      DROP CONSTRAINT IF EXISTS treatment_plan_items_execution_check,
      DROP CONSTRAINT IF EXISTS treatment_plan_items_approval_check,
      DROP CONSTRAINT IF EXISTS treatment_plan_items_estimated_cost_check,
      DROP CONSTRAINT IF EXISTS treatment_plan_items_priority_check,
      DROP CONSTRAINT IF EXISTS treatment_plan_items_tooth_check;
  `);
  await knex.schema.alterTable("treatment_plan_items", (table) => {
    table.dropColumn("execution_status");
    table.dropColumn("approval_status");
    table.dropColumn("estimated_cost");
    table.dropColumn("priority");
    table.dropColumn("surfaces");
    table.dropColumn("tooth_number");
  });
};
