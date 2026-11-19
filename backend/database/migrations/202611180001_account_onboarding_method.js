/** Durable delivery intent cannot be inferred from status: both methods begin INVITED.
 * Unknown historical accounts stay NULL; explicit legacy email actions require invitation evidence.
 */
exports.up = async function (knex) {
  await knex.schema.alterTable("users", (table) => {
    table.text("onboarding_method").nullable();
  });
  await knex.raw("ALTER TABLE users ADD CONSTRAINT users_onboarding_method_check CHECK (onboarding_method IN ('INVITATION', 'TEMPORARY_PASSWORD'))");
};
exports.down = async function (knex) {
  await knex.schema.alterTable("users", (table) => table.dropColumn("onboarding_method"));
};
