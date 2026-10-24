exports.up = async function (knex) {
  await knex.schema.alterTable("services", table => table.string("pricing_unit", 20).nullable());
  await knex.schema.alterTable("treatment_plan_items", table => table.string("pricing_unit_snapshot", 20).nullable());
  await knex.raw("ALTER TABLE services ADD CONSTRAINT services_pricing_unit_check CHECK (pricing_unit IS NULL OR pricing_unit IN ('PER_TOOTH','PER_UNIT','PER_CASE'))");
  await knex.raw("ALTER TABLE treatment_plan_items ADD CONSTRAINT plan_item_pricing_unit_check CHECK (pricing_unit_snapshot IS NULL OR pricing_unit_snapshot IN ('PER_TOOTH','PER_UNIT','PER_CASE'))");
  await knex.raw("ALTER TABLE treatment_plan_items ADD CONSTRAINT plan_item_per_tooth_check CHECK (pricing_unit_snapshot IS DISTINCT FROM 'PER_TOOTH' OR tooth_number IS NOT NULL)");
  // Catalog metadata is prospective. Existing plan items deliberately retain their original interpretation.
  await knex("services").where({ business_code: "FIBER_POST_LASER_FILLING" }).update({ pricing_unit: "PER_TOOTH" });
};

exports.down = async function () {
  throw new Error("Pricing-unit snapshots are clinical history; use a reviewed forward migration.");
};
