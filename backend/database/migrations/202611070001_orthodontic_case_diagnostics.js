/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    CREATE TABLE orthodontic_diagnostic_requests (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      case_id uuid NOT NULL,
      requested_by_doctor_id uuid NOT NULL,
      requested_study varchar(160) NOT NULL,
      clinical_reason text NOT NULL,
      status varchar(24) NOT NULL DEFAULT 'REQUESTED',
      reviewed_findings text,
      reviewed_by_doctor_id uuid,
      reviewed_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT orthodontic_diagnostic_requests_case_fk FOREIGN KEY (clinic_id, case_id) REFERENCES orthodontic_cases(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_diagnostic_requests_doctor_fk FOREIGN KEY (clinic_id, requested_by_doctor_id) REFERENCES doctor_profiles(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_diagnostic_requests_reviewer_fk FOREIGN KEY (clinic_id, reviewed_by_doctor_id) REFERENCES doctor_profiles(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_diagnostic_requests_identity_unique UNIQUE (clinic_id, id),
      CONSTRAINT orthodontic_diagnostic_requests_status_check CHECK (status IN ('REQUESTED','RESULT_ATTACHED','REVIEWED','CANCELLED')),
      CONSTRAINT orthodontic_diagnostic_requests_study_check CHECK (length(btrim(requested_study)) > 0),
      CONSTRAINT orthodontic_diagnostic_requests_reason_check CHECK (length(btrim(clinical_reason)) > 0),
      CONSTRAINT orthodontic_diagnostic_requests_review_check CHECK (
        (status = 'REVIEWED' AND reviewed_findings IS NOT NULL AND length(btrim(reviewed_findings)) > 0 AND reviewed_by_doctor_id IS NOT NULL AND reviewed_at IS NOT NULL)
        OR (status <> 'REVIEWED' AND reviewed_findings IS NULL AND reviewed_by_doctor_id IS NULL AND reviewed_at IS NULL)
      )
    );
    CREATE INDEX orthodontic_diagnostic_requests_case_idx ON orthodontic_diagnostic_requests (clinic_id, case_id, created_at, id);
    CREATE TRIGGER orthodontic_diagnostic_requests_set_updated_at BEFORE UPDATE ON orthodontic_diagnostic_requests FOR EACH ROW EXECUTE FUNCTION set_updated_at();

    CREATE TABLE orthodontic_diagnostic_results (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      request_id uuid NOT NULL,
      attachment_id uuid NOT NULL,
      linked_by uuid NOT NULL,
      linked_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT orthodontic_diagnostic_results_request_fk FOREIGN KEY (clinic_id, request_id) REFERENCES orthodontic_diagnostic_requests(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_diagnostic_results_attachment_fk FOREIGN KEY (clinic_id, attachment_id) REFERENCES patient_attachments(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_diagnostic_results_actor_fk FOREIGN KEY (clinic_id, linked_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_diagnostic_results_request_attachment_unique UNIQUE (clinic_id, request_id, attachment_id),
      CONSTRAINT orthodontic_diagnostic_results_attachment_unique UNIQUE (attachment_id)
    );
    CREATE INDEX orthodontic_diagnostic_results_request_idx ON orthodontic_diagnostic_results (clinic_id, request_id, linked_at, id);

    CREATE TABLE orthodontic_diagnostic_reviews (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      request_id uuid NOT NULL,
      reviewed_by_doctor_id uuid NOT NULL,
      findings text NOT NULL,
      reviewed_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT orthodontic_diagnostic_reviews_request_fk FOREIGN KEY (clinic_id, request_id) REFERENCES orthodontic_diagnostic_requests(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_diagnostic_reviews_doctor_fk FOREIGN KEY (clinic_id, reviewed_by_doctor_id) REFERENCES doctor_profiles(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_diagnostic_reviews_identity_unique UNIQUE (clinic_id, id),
      CONSTRAINT orthodontic_diagnostic_reviews_findings_check CHECK (length(btrim(findings)) > 0)
    );
    CREATE INDEX orthodontic_diagnostic_reviews_request_idx ON orthodontic_diagnostic_reviews (clinic_id, request_id, reviewed_at, id);

    CREATE TABLE orthodontic_case_proposals (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      case_id uuid NOT NULL,
      version integer NOT NULL,
      status varchar(20) NOT NULL DEFAULT 'CURRENT',
      proposed_treatment text NOT NULL,
      expected_duration_months smallint NOT NULL,
      follow_up_interval_days smallint NOT NULL,
      follow_up_duration_minutes smallint NOT NULL,
      created_by_doctor_id uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      superseded_at timestamptz,
      CONSTRAINT orthodontic_case_proposals_case_fk FOREIGN KEY (clinic_id, case_id) REFERENCES orthodontic_cases(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_case_proposals_doctor_fk FOREIGN KEY (clinic_id, created_by_doctor_id) REFERENCES doctor_profiles(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_case_proposals_identity_unique UNIQUE (clinic_id, id),
      CONSTRAINT orthodontic_case_proposals_version_unique UNIQUE (case_id, version),
      CONSTRAINT orthodontic_case_proposals_status_check CHECK (status IN ('CURRENT','SUPERSEDED')),
      CONSTRAINT orthodontic_case_proposals_text_check CHECK (length(btrim(proposed_treatment)) > 0),
      CONSTRAINT orthodontic_case_proposals_duration_check CHECK (expected_duration_months BETWEEN 1 AND 120),
      CONSTRAINT orthodontic_case_proposals_interval_check CHECK (follow_up_interval_days BETWEEN 1 AND 365),
      CONSTRAINT orthodontic_case_proposals_visit_duration_check CHECK (follow_up_duration_minutes BETWEEN 5 AND 480),
      CONSTRAINT orthodontic_case_proposals_superseded_check CHECK ((status = 'CURRENT' AND superseded_at IS NULL) OR (status = 'SUPERSEDED' AND superseded_at IS NOT NULL))
    );
    CREATE UNIQUE INDEX orthodontic_case_proposals_one_current_idx ON orthodontic_case_proposals (clinic_id, case_id) WHERE status = 'CURRENT';
    CREATE INDEX orthodontic_case_proposals_history_idx ON orthodontic_case_proposals (clinic_id, case_id, version DESC);
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  const [{ count }] = await knex('orthodontic_diagnostic_requests').count({ count: '*' });
  if (Number(count) > 0) throw new Error('Cannot remove orthodontic diagnostic history');
  await knex.schema.dropTableIfExists('orthodontic_case_proposals');
  await knex.schema.dropTableIfExists('orthodontic_diagnostic_reviews');
  await knex.schema.dropTableIfExists('orthodontic_diagnostic_results');
  await knex.schema.dropTableIfExists('orthodontic_diagnostic_requests');
};
