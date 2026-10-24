/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    ALTER TABLE patients
      ALTER COLUMN phone TYPE varchar(50),
      ALTER COLUMN secondary_phone TYPE varchar(50)
  `);
};

/** @param {import('knex').Knex} _knex */
exports.down = async function down(_knex) {
  throw new Error(
    "Irreversible migration: narrowing patient phone fields from 50 to 30 may cause data loss; use a forward corrective migration after validating stored lengths",
  );
};
