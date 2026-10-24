/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    CREATE TABLE orthodontic_cases (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      origin_branch_id uuid NOT NULL,
      responsible_doctor_id uuid NOT NULL,
      treatment_plan_id uuid,
      diagnosis_summary text NOT NULL,
      actual_start_date date,
      clinical_stage varchar(160),
      estimated_duration_months smallint,
      status varchar(20) NOT NULL DEFAULT 'ACTIVE',
      version integer NOT NULL DEFAULT 1,
      created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT orthodontic_cases_patient_fk FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_cases_branch_fk FOREIGN KEY (clinic_id, origin_branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_cases_doctor_fk FOREIGN KEY (clinic_id, responsible_doctor_id) REFERENCES doctor_profiles(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_cases_plan_fk FOREIGN KEY (clinic_id, treatment_plan_id) REFERENCES treatment_plans(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_cases_actor_fk FOREIGN KEY (clinic_id, created_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_cases_clinic_id_unique UNIQUE (clinic_id, id),
      CONSTRAINT orthodontic_cases_status_check CHECK (status IN ('ACTIVE','COMPLETED','CANCELLED')),
      CONSTRAINT orthodontic_cases_version_check CHECK (version > 0),
      CONSTRAINT orthodontic_cases_duration_check CHECK (estimated_duration_months IS NULL OR estimated_duration_months BETWEEN 1 AND 120)
    );
    CREATE UNIQUE INDEX orthodontic_cases_one_active_patient_idx ON orthodontic_cases (clinic_id, patient_id) WHERE status = 'ACTIVE';
    CREATE UNIQUE INDEX orthodontic_cases_plan_unique_idx ON orthodontic_cases (treatment_plan_id) WHERE treatment_plan_id IS NOT NULL;
    CREATE INDEX orthodontic_cases_doctor_idx ON orthodontic_cases (clinic_id, responsible_doctor_id, status);
    CREATE TRIGGER orthodontic_cases_set_updated_at BEFORE UPDATE ON orthodontic_cases FOR EACH ROW EXECUTE FUNCTION set_updated_at();

    CREATE TABLE orthodontic_follow_up_notes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      case_id uuid NOT NULL,
      visit_id uuid NOT NULL,
      author_doctor_id uuid NOT NULL,
      main_note text,
      upper_arch_note text,
      lower_arch_note text,
      patient_instructions text,
      next_step_note text,
      status varchar(20) NOT NULL DEFAULT 'DRAFT',
      version integer NOT NULL DEFAULT 1,
      finalized_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT orthodontic_notes_case_fk FOREIGN KEY (clinic_id, case_id) REFERENCES orthodontic_cases(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_notes_visit_fk FOREIGN KEY (clinic_id, visit_id) REFERENCES visits(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_notes_doctor_fk FOREIGN KEY (clinic_id, author_doctor_id) REFERENCES doctor_profiles(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_notes_clinic_id_unique UNIQUE (clinic_id, id),
      CONSTRAINT orthodontic_notes_visit_unique UNIQUE (visit_id),
      CONSTRAINT orthodontic_notes_status_check CHECK (status IN ('DRAFT','FINALIZED')),
      CONSTRAINT orthodontic_notes_version_check CHECK (version > 0),
      CONSTRAINT orthodontic_notes_finalization_check CHECK ((status = 'DRAFT' AND finalized_at IS NULL) OR (status = 'FINALIZED' AND finalized_at IS NOT NULL))
    );
    CREATE INDEX orthodontic_notes_case_history_idx ON orthodontic_follow_up_notes (clinic_id, case_id, finalized_at DESC, created_at DESC);
    CREATE TRIGGER orthodontic_notes_set_updated_at BEFORE UPDATE ON orthodontic_follow_up_notes FOR EACH ROW EXECUTE FUNCTION set_updated_at();

    CREATE TABLE orthodontic_note_addenda (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      note_id uuid NOT NULL,
      clarification text NOT NULL,
      reason text NOT NULL,
      author_user_id uuid NOT NULL,
      author_doctor_id uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT orthodontic_addenda_note_fk FOREIGN KEY (clinic_id, note_id) REFERENCES orthodontic_follow_up_notes(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_addenda_user_fk FOREIGN KEY (clinic_id, author_user_id) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_addenda_doctor_fk FOREIGN KEY (clinic_id, author_doctor_id) REFERENCES doctor_profiles(clinic_id, id) ON DELETE RESTRICT
    );
    CREATE INDEX orthodontic_addenda_note_idx ON orthodontic_note_addenda (clinic_id, note_id, created_at);
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  const [{ count }] = await knex("orthodontic_cases").count("id as count");
  if (Number(count) > 0) throw new Error("Cannot remove orthodontic clinical history");
  await knex.schema.dropTableIfExists("orthodontic_note_addenda");
  await knex.schema.dropTableIfExists("orthodontic_follow_up_notes");
  await knex.schema.dropTableIfExists("orthodontic_cases");
};
