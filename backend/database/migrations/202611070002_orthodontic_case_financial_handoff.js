/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    ALTER TABLE orthodontic_cases
      ADD COLUMN clinical_progress_status varchar(32);

    UPDATE orthodontic_cases
    SET clinical_progress_status = CASE status
      WHEN 'COMPLETED' THEN 'COMPLETED'
      WHEN 'CANCELLED' THEN 'DISCONTINUED'
      ELSE 'ACTIVE_TREATMENT'
    END;

    ALTER TABLE orthodontic_cases
      ALTER COLUMN clinical_progress_status SET NOT NULL,
      ALTER COLUMN clinical_progress_status SET DEFAULT 'ACTIVE_TREATMENT',
      ADD CONSTRAINT orthodontic_cases_clinical_progress_check
        CHECK (clinical_progress_status IN ('PREPARATION','ACTIVE_TREATMENT','FOLLOW_UP_SCHEDULED','FOLLOW_UP_MISSED','COMPLETED','DISCONTINUED')),
      ADD CONSTRAINT orthodontic_cases_lifecycle_progress_check
        CHECK (
          (status = 'ACTIVE' AND clinical_progress_status IN ('PREPARATION','ACTIVE_TREATMENT','FOLLOW_UP_SCHEDULED','FOLLOW_UP_MISSED'))
          OR (status = 'COMPLETED' AND clinical_progress_status = 'COMPLETED')
          OR (status = 'CANCELLED' AND clinical_progress_status = 'DISCONTINUED')
        );

    CREATE INDEX orthodontic_cases_progress_idx
      ON orthodontic_cases (clinic_id, responsible_doctor_id, clinical_progress_status, updated_at DESC);

    ALTER TABLE orthodontic_case_proposals
      ADD CONSTRAINT orthodontic_case_proposals_financial_reference_unique
        UNIQUE (clinic_id, id, version);

    ALTER TABLE orthodontic_agreement_versions
      ADD COLUMN clinical_proposal_id uuid,
      ADD COLUMN clinical_proposal_version integer,
      ADD COLUMN acceptance_policy_status varchar(32) NOT NULL DEFAULT 'LEGACY_WORKFLOW',
      ADD CONSTRAINT orthodontic_agreement_versions_proposal_fk
        FOREIGN KEY (clinic_id, clinical_proposal_id, clinical_proposal_version)
        REFERENCES orthodontic_case_proposals(clinic_id, id, version) ON DELETE RESTRICT,
      ADD CONSTRAINT orthodontic_agreement_versions_proposal_shape_check
        CHECK (
          (clinical_proposal_id IS NULL AND clinical_proposal_version IS NULL)
          OR (clinical_proposal_id IS NOT NULL AND clinical_proposal_version IS NOT NULL AND clinical_proposal_version > 0)
        ),
      ADD CONSTRAINT orthodontic_agreement_versions_acceptance_policy_check
        CHECK (acceptance_policy_status IN ('LEGACY_WORKFLOW','UNRESOLVED')),
      ADD CONSTRAINT orthodontic_agreement_versions_unresolved_acceptance_check
        CHECK (
          acceptance_policy_status <> 'UNRESOLVED'
          OR (
            acceptance_method IS NULL
            AND acceptance_reference IS NULL
            AND acceptance_recorded_by IS NULL
            AND accepted_at IS NULL
            AND approved_by IS NULL
            AND approved_at IS NULL
            AND activated_at IS NULL
          )
        );

    CREATE INDEX orthodontic_agreement_versions_proposal_idx
      ON orthodontic_agreement_versions (clinic_id, clinical_proposal_id, clinical_proposal_version);
  `)
}

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  void knex
  throw new Error('Migration 81 is forward-only: clinical progress and agreement provenance must not be discarded')
}
