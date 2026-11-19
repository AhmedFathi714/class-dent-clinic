/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    ALTER TABLE users
      ADD COLUMN must_change_password boolean NOT NULL DEFAULT false,
      ADD COLUMN temporary_password_expires_at timestamptz,
      ADD CONSTRAINT users_temporary_credential_state_check CHECK (
        (must_change_password = false AND temporary_password_expires_at IS NULL)
        OR (must_change_password = true AND temporary_password_expires_at IS NOT NULL AND password_hash IS NOT NULL)
      );
  `);
};

exports.down = async function down() {
  throw new Error("Temporary credential state is forward-only; recover using a verified backup");
};
