/**
 * Session revocation is keyed by the refresh JWT jti, stored as refresh_tokens.id.
 * The old token_hash column is no longer needed and must not contain raw tokens.
 * @param {import('knex').Knex} knex
 */
exports.up = async function up(knex) {
  await knex.schema.alterTable("refresh_tokens", (table) => {
    table.dropColumn("token_hash");
  });
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.schema.alterTable("refresh_tokens", (table) => {
    table.string("token_hash", 64).nullable().unique();
  });
};
