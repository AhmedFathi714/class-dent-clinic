/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.schema.alterTable("appointments", (table) => {
    table.smallint("request_canonical_version").nullable();
    table.string("request_fingerprint", 64).nullable();
  });
  await knex.raw(`
    ALTER TABLE appointments
      ADD CONSTRAINT appointments_request_identity_pair_check CHECK (
        (request_canonical_version IS NULL AND request_fingerprint IS NULL)
        OR (
          request_canonical_version IS NOT NULL
          AND request_canonical_version > 0
          AND request_fingerprint IS NOT NULL
          AND request_fingerprint ~ '^[a-f0-9]{64}$'
        )
      );
  `);
};

exports.down = async function down() {
  throw new Error(
    "Appointment request fingerprints are durable idempotency history and cannot be rolled back safely",
  );
};
