/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  const duplicateResult = await knex.raw(`
    SELECT COUNT(*)::int AS group_count
    FROM (
      SELECT lower(email)
      FROM users
      WHERE email IS NOT NULL
      GROUP BY lower(email)
      HAVING COUNT(*) > 1
    ) duplicate_emails
  `);
  if (Number(duplicateResult.rows[0].group_count) > 0) {
    throw new Error("Cannot enforce global email uniqueness while duplicate email groups exist");
  }

  await knex.raw("DROP INDEX IF EXISTS users_clinic_email_unique_idx");
  await knex.raw(`
    CREATE UNIQUE INDEX users_email_global_unique_idx
    ON users (lower(email))
    WHERE email IS NOT NULL
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.raw("DROP INDEX IF EXISTS users_email_global_unique_idx");
  await knex.raw(`
    CREATE UNIQUE INDEX IF NOT EXISTS users_clinic_email_unique_idx
    ON users (clinic_id, lower(email))
    WHERE email IS NOT NULL
  `);
};
