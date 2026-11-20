/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw('LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE');
  const duplicateResult = await knex.raw(`
    SELECT COUNT(*)::int AS group_count
    FROM (
      SELECT lower(username)
      FROM users
      GROUP BY lower(username)
      HAVING COUNT(*) > 1
    ) duplicate_usernames
  `);
  if (Number(duplicateResult.rows[0].group_count) > 0) {
    throw new Error('Cannot enforce global username uniqueness while legacy case-insensitive username collision groups exist');
  }

  await knex.raw('ALTER TABLE users DROP CONSTRAINT users_clinic_username_unique');
  await knex.raw('CREATE UNIQUE INDEX users_username_global_unique_idx ON users (lower(username))');
};

exports.down = async function down() {
  throw new Error('Global login identity uniqueness is forward-only; resolve through a reviewed forward migration');
};
