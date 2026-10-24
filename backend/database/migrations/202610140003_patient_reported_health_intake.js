/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    CREATE TABLE patient_health_intakes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      appointment_id uuid NOT NULL,
      visit_id uuid,
      complaint text,
      change_status varchar(30) NOT NULL,
      questionnaire jsonb NOT NULL DEFAULT '{}'::jsonb,
      source varchar(30) NOT NULL DEFAULT 'PATIENT_REPORTED',
      review_state varchar(40) NOT NULL DEFAULT 'PENDING_DOCTOR_REVIEW',
      captured_by uuid NOT NULL,
      captured_at timestamptz NOT NULL DEFAULT now(),
      reviewed_by uuid,
      reviewed_at timestamptz,
      official_medical_history_version integer,
      CONSTRAINT patient_health_intakes_patient_fk FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_health_intakes_appointment_fk FOREIGN KEY (clinic_id, appointment_id) REFERENCES appointments(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_health_intakes_visit_fk FOREIGN KEY (clinic_id, visit_id) REFERENCES visits(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_health_intakes_captured_by_fk FOREIGN KEY (clinic_id, captured_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_health_intakes_reviewed_by_fk FOREIGN KEY (clinic_id, reviewed_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_health_intakes_clinic_id_unique UNIQUE (clinic_id, id),
      CONSTRAINT patient_health_intakes_appointment_unique UNIQUE (clinic_id, appointment_id),
      CONSTRAINT patient_health_intakes_change_check CHECK (change_status IN ('FIRST_VISIT','NO_CHANGE','CHANGE_REPORTED','UNKNOWN')),
      CONSTRAINT patient_health_intakes_source_check CHECK (source = 'PATIENT_REPORTED'),
      CONSTRAINT patient_health_intakes_review_check CHECK (
        (review_state = 'PENDING_DOCTOR_REVIEW' AND reviewed_by IS NULL AND reviewed_at IS NULL AND official_medical_history_version IS NULL)
        OR
        (review_state = 'DOCTOR_CONFIRMED' AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL AND official_medical_history_version IS NOT NULL)
      )
    );
    CREATE INDEX patient_health_intakes_pending_idx ON patient_health_intakes (clinic_id, patient_id, captured_at DESC) WHERE review_state = 'PENDING_DOCTOR_REVIEW';
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) { await knex.schema.dropTable("patient_health_intakes"); };
