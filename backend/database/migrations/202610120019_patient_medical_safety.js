exports.up = async function up(knex) {
  await knex.raw(`
    CREATE TABLE patient_medical_safety (
      patient_id uuid PRIMARY KEY,
      clinic_id uuid NOT NULL,
      allergies text,
      chronic_conditions text,
      current_medications text,
      important_medical_notes text,
      version integer NOT NULL DEFAULT 1,
      updated_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT patient_medical_safety_patient_fk
        FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_medical_safety_actor_fk
        FOREIGN KEY (clinic_id, updated_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_medical_safety_version_check CHECK (version > 0),
      CONSTRAINT patient_medical_safety_clinic_id_unique UNIQUE (clinic_id, patient_id)
    );
    CREATE INDEX patient_medical_safety_clinic_idx ON patient_medical_safety (clinic_id, patient_id);
  `);
};

exports.down = async function down(knex) {
  await knex.schema.dropTable("patient_medical_safety");
};
