exports.up = async function up(knex) {
  await knex.raw(`
    ALTER TABLE patient_medical_safety
      ADD COLUMN reviewed_at timestamptz,
      ADD COLUMN reviewed_by uuid;

    ALTER TABLE patient_medical_safety
      ADD CONSTRAINT patient_medical_safety_reviewer_fk
      FOREIGN KEY (clinic_id, reviewed_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT;

    CREATE TABLE patient_medical_safety_history (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      version integer NOT NULL,
      allergies text,
      chronic_conditions text,
      current_medications text,
      important_medical_notes text,
      reviewed_at timestamptz NOT NULL,
      reviewed_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT patient_medical_safety_history_patient_fk
        FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_medical_safety_history_reviewer_fk
        FOREIGN KEY (clinic_id, reviewed_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_medical_safety_history_version_unique UNIQUE (clinic_id, patient_id, version),
      CONSTRAINT patient_medical_safety_history_version_check CHECK (version > 0)
    );

    CREATE INDEX patient_medical_safety_history_lookup_idx
      ON patient_medical_safety_history (clinic_id, patient_id, version DESC);

    UPDATE patient_medical_safety
      SET reviewed_at = updated_at, reviewed_by = updated_by
      WHERE reviewed_at IS NULL;

    INSERT INTO patient_medical_safety_history (
      clinic_id, patient_id, version, allergies, chronic_conditions,
      current_medications, important_medical_notes, reviewed_at, reviewed_by
    )
    SELECT clinic_id, patient_id, version, allergies, chronic_conditions,
           current_medications, important_medical_notes, updated_at, updated_by
    FROM patient_medical_safety
    ON CONFLICT (clinic_id, patient_id, version) DO NOTHING;

    ALTER TABLE visits ADD COLUMN health_history_changed boolean;
  `);
};

exports.down = async function down(knex) {
  await knex.raw(`
    ALTER TABLE visits DROP COLUMN health_history_changed;
    DROP TABLE patient_medical_safety_history;
    ALTER TABLE patient_medical_safety DROP CONSTRAINT patient_medical_safety_reviewer_fk;
    ALTER TABLE patient_medical_safety DROP COLUMN reviewed_by, DROP COLUMN reviewed_at;
  `);
};
