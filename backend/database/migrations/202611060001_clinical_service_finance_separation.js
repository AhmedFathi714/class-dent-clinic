/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    ALTER TABLE visit_service_lines
      DROP CONSTRAINT IF EXISTS visit_service_lines_zero_reason_check,
      ALTER COLUMN actual_charge DROP NOT NULL;

    ALTER TABLE visit_service_lines
      ADD COLUMN clinical_status varchar(20) NOT NULL DEFAULT 'COMPLETED',
      ADD COLUMN quantity integer NOT NULL DEFAULT 1,
      ADD CONSTRAINT visit_service_lines_clinical_status_check
        CHECK (clinical_status IN ('PLANNED','IN_PROGRESS','COMPLETED')),
      ADD CONSTRAINT visit_service_lines_quantity_check
        CHECK (quantity > 0 AND quantity <= 100),
      ADD CONSTRAINT visit_service_lines_zero_reason_check
        CHECK (
          actual_charge IS NULL
          OR actual_charge > 0
          OR treatment_plan_item_id IS NOT NULL
          OR nullif(btrim(zero_charge_reason), '') IS NOT NULL
        );
  `);
};

exports.down = async function down() {
  throw new Error(
    "Clinical/financial separation is irreversible because new clinical lines may not contain a monetary amount",
  );
};
