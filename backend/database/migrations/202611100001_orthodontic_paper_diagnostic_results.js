/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    CREATE TABLE orthodontic_diagnostic_paper_results (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      request_id uuid NOT NULL,
      title varchar(180) NOT NULL,
      document_date date,
      note text,
      recorded_by uuid NOT NULL,
      received_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT orthodontic_diagnostic_paper_results_request_fk
        FOREIGN KEY (clinic_id, request_id)
        REFERENCES orthodontic_diagnostic_requests(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_diagnostic_paper_results_actor_fk
        FOREIGN KEY (clinic_id, recorded_by)
        REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_diagnostic_paper_results_identity_unique UNIQUE (clinic_id, id),
      CONSTRAINT orthodontic_diagnostic_paper_results_title_check CHECK (length(btrim(title)) > 0),
      CONSTRAINT orthodontic_diagnostic_paper_results_note_check CHECK (note IS NULL OR length(btrim(note)) > 0)
    );
    CREATE INDEX orthodontic_diagnostic_paper_results_request_idx
      ON orthodontic_diagnostic_paper_results (clinic_id, request_id, received_at, id);
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  const [{ count }] = await knex("orthodontic_diagnostic_paper_results").count({ count: "*" });
  if (Number(count) > 0) throw new Error("Cannot remove orthodontic paper diagnostic history");
  await knex.schema.dropTableIfExists("orthodontic_diagnostic_paper_results");
};
