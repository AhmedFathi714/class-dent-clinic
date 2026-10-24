/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    CREATE TABLE announcement_recipients (
      clinic_id uuid NOT NULL,
      announcement_id uuid NOT NULL,
      user_id uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (announcement_id, user_id),
      CONSTRAINT announcement_recipients_announcement_fk
        FOREIGN KEY (clinic_id, announcement_id)
        REFERENCES management_announcements(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT announcement_recipients_user_fk
        FOREIGN KEY (clinic_id, user_id)
        REFERENCES users(clinic_id, id) ON DELETE RESTRICT
    );
    CREATE INDEX announcement_recipients_user_feed_idx
      ON announcement_recipients (clinic_id, user_id, created_at DESC);
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.schema.dropTable("announcement_recipients");
};
