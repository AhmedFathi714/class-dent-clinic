/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    CREATE TABLE clinical_visit_addenda (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      visit_id uuid NOT NULL,
      author_doctor_id uuid NOT NULL,
      clarification text NOT NULL,
      reason text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT clinical_visit_addenda_visit_fk FOREIGN KEY (clinic_id, visit_id)
        REFERENCES visits(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT clinical_visit_addenda_author_fk FOREIGN KEY (clinic_id, author_doctor_id)
        REFERENCES doctor_profiles(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT clinical_visit_addenda_clarification_check CHECK (length(btrim(clarification)) > 0),
      CONSTRAINT clinical_visit_addenda_reason_check CHECK (length(btrim(reason)) > 0)
    );
    CREATE INDEX clinical_visit_addenda_visit_created_idx
      ON clinical_visit_addenda (clinic_id, visit_id, created_at, id);

    CREATE TABLE finance_external_reference_corrections (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      payment_id uuid NOT NULL,
      old_external_reference varchar(180),
      new_external_reference varchar(180),
      reason text NOT NULL,
      corrected_by uuid NOT NULL,
      corrected_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      idempotency_key varchar(120) NOT NULL,
      CONSTRAINT finance_reference_corrections_payment_fk FOREIGN KEY (clinic_id, payment_id)
        REFERENCES payments(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT finance_reference_corrections_actor_fk FOREIGN KEY (clinic_id, corrected_by)
        REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT finance_reference_corrections_reason_check CHECK (length(btrim(reason)) > 0),
      CONSTRAINT finance_reference_corrections_changed_check
        CHECK (old_external_reference IS DISTINCT FROM new_external_reference),
      CONSTRAINT finance_reference_corrections_retry_unique UNIQUE (clinic_id, idempotency_key)
    );
    CREATE INDEX finance_reference_corrections_payment_created_idx
      ON finance_external_reference_corrections (clinic_id, payment_id, corrected_at, id);

    CREATE TABLE review_invitation_jobs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      branch_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      appointment_id uuid NOT NULL,
      visit_id uuid NOT NULL,
      purpose varchar(40) NOT NULL DEFAULT 'POST_CHECKOUT_REVIEW',
      status varchar(40) NOT NULL DEFAULT 'PENDING_PROVIDER_CONFIGURATION',
      scheduled_for timestamptz NOT NULL,
      checkout_at timestamptz NOT NULL,
      source_event varchar(60) NOT NULL DEFAULT 'CHECKOUT_COMPLETED',
      created_by uuid NOT NULL,
      sent_at timestamptz,
      cancelled_at timestamptz,
      cancellation_reason text,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT review_invitation_jobs_branch_fk FOREIGN KEY (clinic_id, branch_id)
        REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT review_invitation_jobs_patient_fk FOREIGN KEY (clinic_id, patient_id)
        REFERENCES patients(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT review_invitation_jobs_appointment_fk FOREIGN KEY (clinic_id, appointment_id)
        REFERENCES appointments(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT review_invitation_jobs_visit_fk FOREIGN KEY (clinic_id, visit_id)
        REFERENCES visits(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT review_invitation_jobs_actor_fk FOREIGN KEY (clinic_id, created_by)
        REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT review_invitation_jobs_purpose_check CHECK (purpose = 'POST_CHECKOUT_REVIEW'),
      CONSTRAINT review_invitation_jobs_status_check CHECK (
        status IN ('PENDING_PROVIDER_CONFIGURATION', 'PENDING', 'SENT', 'CANCELLED', 'FAILED', 'POLICY_REVIEW_REQUIRED')
      ),
      CONSTRAINT review_invitation_jobs_schedule_check CHECK (scheduled_for >= checkout_at),
      CONSTRAINT review_invitation_jobs_identity_unique UNIQUE (clinic_id, visit_id, purpose)
    );
    CREATE INDEX review_invitation_jobs_due_idx
      ON review_invitation_jobs (clinic_id, status, scheduled_for);

    INSERT INTO permissions (id, code, description, is_active)
    VALUES
      (gen_random_uuid(), 'payments.external_reference.correct', 'payments.external_reference.correct', true),
      (gen_random_uuid(), 'audit.view', 'audit.view', true)
    ON CONFLICT (code) DO UPDATE SET description = EXCLUDED.description, is_active = true;

    INSERT INTO role_permissions (clinic_id, role_id, permission_id)
    SELECT role.clinic_id, role.id, permission.id
    FROM roles role
    CROSS JOIN permissions permission
    WHERE role.code = 'OWNER'
      AND permission.code IN ('payments.external_reference.correct', 'audit.view')
    ON CONFLICT (role_id, permission_id) DO NOTHING;
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  const [{ addenda }, { corrections }, { jobs }] = await Promise.all([
    knex('clinical_visit_addenda').count('* as addenda').first(),
    knex('finance_external_reference_corrections').count('* as corrections').first(),
    knex('review_invitation_jobs').count('* as jobs').first(),
  ]);
  if (Number(addenda) || Number(corrections) || Number(jobs)) {
    throw new Error('Cannot remove recorded clinical, financial-reference, or review-invitation history');
  }
  await knex.raw(`
    DELETE FROM role_permissions
    WHERE permission_id IN (
      SELECT id FROM permissions WHERE code IN ('payments.external_reference.correct', 'audit.view')
    );
    DELETE FROM permissions WHERE code IN ('payments.external_reference.correct', 'audit.view');
    DROP TABLE review_invitation_jobs;
    DROP TABLE finance_external_reference_corrections;
    DROP TABLE clinical_visit_addenda;
  `);
};
