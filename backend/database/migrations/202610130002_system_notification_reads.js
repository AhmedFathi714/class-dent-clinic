/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    CREATE TABLE system_notification_reads (
      clinic_id uuid NOT NULL,
      user_id uuid NOT NULL,
      notification_key varchar(80) NOT NULL,
      signature varchar(160) NOT NULL,
      read_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (user_id, notification_key),
      CONSTRAINT system_notification_reads_user_fk
        FOREIGN KEY (clinic_id, user_id) REFERENCES users(clinic_id, id) ON DELETE RESTRICT
    );
    CREATE INDEX system_notification_reads_user_idx
      ON system_notification_reads (clinic_id, user_id, read_at DESC);
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists("system_notification_reads");
};
