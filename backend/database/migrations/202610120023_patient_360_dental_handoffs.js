exports.up = async function up(knex) {
  await knex.schema.alterTable("patients", (table) => {
    table.string("occupation", 160).nullable();
    table.string("emergency_contact_relationship", 100).nullable();
    table.string("referral_source", 40).nullable();
    table.string("referral_source_note", 240).nullable();
  });
  await knex.raw(`ALTER TABLE patients ADD CONSTRAINT patients_referral_source_check CHECK (referral_source IS NULL OR referral_source IN ('GOOGLE','INSTAGRAM','FACEBOOK','ADVERTISEMENT','PERSON_REFERRAL','OTHER'))`);

  await knex.schema.alterTable("patient_medical_safety", (table) => table.jsonb("questionnaire").notNullable().defaultTo("{}"));
  await knex.schema.alterTable("patient_medical_safety_history", (table) => table.jsonb("questionnaire").notNullable().defaultTo("{}"));
  await knex.schema.alterTable("visits", (table) => {
    table.text("administrative_diagnosis_summary").nullable();
    table.text("payment_notes").nullable();
  });
  await knex.raw(`ALTER TABLE treatment_plan_items ADD CONSTRAINT treatment_plan_items_clinic_id_unique UNIQUE (clinic_id, id)`);

  await knex.raw(`
    CREATE TABLE dental_chart_events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      tooth_number smallint NOT NULL CHECK (tooth_number BETWEEN 1 AND 32),
      event_type text NOT NULL CHECK (event_type IN ('FINDING','WORK_COMPLETED','PLANNED_TREATMENT')),
      condition text NOT NULL CHECK (condition IN ('HEALTHY','CARIES','FILLED','MISSING','CROWN','ROOT_CANAL','IMPLANT','OTHER')),
      surfaces text[] NOT NULL DEFAULT '{}',
      notes text,
      visit_id uuid,
      treatment_plan_item_id uuid,
      recorded_by uuid NOT NULL,
      recorded_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT dental_chart_events_patient_fk FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT dental_chart_events_visit_fk FOREIGN KEY (clinic_id, visit_id) REFERENCES visits(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT dental_chart_events_plan_item_fk FOREIGN KEY (clinic_id, treatment_plan_item_id) REFERENCES treatment_plan_items(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT dental_chart_events_actor_fk FOREIGN KEY (clinic_id, recorded_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT
    );
    CREATE INDEX dental_chart_events_patient_tooth_idx ON dental_chart_events (clinic_id, patient_id, tooth_number, recorded_at DESC);

    CREATE TABLE reception_handoffs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      branch_id uuid NOT NULL,
      visit_id uuid NOT NULL,
      appointment_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      doctor_id uuid NOT NULL,
      diagnosis_summary text,
      visit_summary text,
      amount_due numeric(12,2) NOT NULL DEFAULT 0 CHECK (amount_due >= 0),
      payment_notes text,
      follow_up_needed boolean NOT NULL DEFAULT false,
      call_center_follow_up_needed boolean NOT NULL DEFAULT false,
      status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','ACKNOWLEDGED')),
      created_by uuid NOT NULL,
      acknowledged_by uuid,
      acknowledged_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT reception_handoffs_visit_unique UNIQUE (visit_id),
      CONSTRAINT reception_handoffs_visit_fk FOREIGN KEY (clinic_id, visit_id) REFERENCES visits(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT reception_handoffs_appointment_fk FOREIGN KEY (clinic_id, appointment_id) REFERENCES appointments(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT reception_handoffs_patient_fk FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT reception_handoffs_branch_fk FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT reception_handoffs_doctor_fk FOREIGN KEY (clinic_id, doctor_id) REFERENCES doctor_profiles(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT reception_handoffs_creator_fk FOREIGN KEY (clinic_id, created_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT reception_handoffs_acknowledger_fk FOREIGN KEY (clinic_id, acknowledged_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT
    );
    CREATE INDEX reception_handoffs_queue_idx ON reception_handoffs (clinic_id, branch_id, status, created_at DESC);
  `);
};

exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists("reception_handoffs");
  await knex.schema.dropTableIfExists("dental_chart_events");
  await knex.raw("ALTER TABLE treatment_plan_items DROP CONSTRAINT IF EXISTS treatment_plan_items_clinic_id_unique");
  await knex.schema.alterTable("visits", (table) => {
    table.dropColumn("administrative_diagnosis_summary");
    table.dropColumn("payment_notes");
  });
  await knex.schema.alterTable("patient_medical_safety_history", (table) => table.dropColumn("questionnaire"));
  await knex.schema.alterTable("patient_medical_safety", (table) => table.dropColumn("questionnaire"));
  await knex.raw("ALTER TABLE patients DROP CONSTRAINT IF EXISTS patients_referral_source_check");
  await knex.schema.alterTable("patients", (table) => {
    table.dropColumn("occupation");
    table.dropColumn("emergency_contact_relationship");
    table.dropColumn("referral_source");
    table.dropColumn("referral_source_note");
  });
};
