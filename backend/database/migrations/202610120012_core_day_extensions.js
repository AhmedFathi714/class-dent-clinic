const permissions = [
  "treatment_plans.view", "treatment_plans.manage",
  "followups.view", "followups.manage", "contact_attempts.create",
  "expense_categories.view", "expense_categories.manage",
];

const roleMappings = {
  OWNER: permissions,
  RECEPTION: ["expense_categories.view"],
  CALL_CENTER: ["followups.view", "followups.manage", "contact_attempts.create"],
  DOCTOR: ["treatment_plans.view", "treatment_plans.manage"],
};

const expenseCategories = ["مستلزمات طبية", "كهرباء", "مياه", "إيجار", "رواتب", "شراء مستلزمات", "أخرى"];
const additionalServices = ["خلع جراحي", "تركيب مؤقت", "تركيب دائم"];

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    ALTER TABLE appointments DROP CONSTRAINT appointments_purpose_check;
    ALTER TABLE appointments ADD CONSTRAINT appointments_purpose_check
      CHECK (purpose IN ('FIRST_VISIT','CONSULTATION','FOLLOW_UP','TREATMENT_SESSION','ORTHODONTIC_FOLLOW_UP','EMERGENCY','OTHER'));

    ALTER TABLE visits ADD COLUMN follow_up_reason text;

    CREATE TABLE treatment_plans (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), clinic_id uuid NOT NULL, patient_id uuid NOT NULL,
      doctor_id uuid NOT NULL, source_visit_id uuid, status varchar(20) NOT NULL DEFAULT 'PROPOSED',
      notes text, version integer NOT NULL DEFAULT 1, created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT treatment_plans_patient_fk FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT treatment_plans_doctor_fk FOREIGN KEY (clinic_id, doctor_id) REFERENCES doctor_profiles(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT treatment_plans_visit_fk FOREIGN KEY (clinic_id, source_visit_id) REFERENCES visits(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT treatment_plans_actor_fk FOREIGN KEY (clinic_id, created_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT treatment_plans_clinic_id_unique UNIQUE (clinic_id, id),
      CONSTRAINT treatment_plans_source_visit_unique UNIQUE (source_visit_id),
      CONSTRAINT treatment_plans_status_check CHECK (status IN ('PROPOSED','IN_PROGRESS','COMPLETED','CANCELLED')),
      CONSTRAINT treatment_plans_version_check CHECK (version > 0)
    );
    CREATE INDEX treatment_plans_patient_idx ON treatment_plans (clinic_id, patient_id, created_at DESC);
    CREATE TRIGGER treatment_plans_set_updated_at BEFORE UPDATE ON treatment_plans FOR EACH ROW EXECUTE FUNCTION set_updated_at();

    CREATE TABLE treatment_plan_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), clinic_id uuid NOT NULL, treatment_plan_id uuid NOT NULL,
      service_id uuid, description varchar(500) NOT NULL, sequence smallint NOT NULL,
      status varchar(20) NOT NULL DEFAULT 'PROPOSED', notes text,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT treatment_plan_items_plan_fk FOREIGN KEY (clinic_id, treatment_plan_id) REFERENCES treatment_plans(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT treatment_plan_items_service_fk FOREIGN KEY (clinic_id, service_id) REFERENCES services(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT treatment_plan_items_sequence_unique UNIQUE (treatment_plan_id, sequence),
      CONSTRAINT treatment_plan_items_sequence_check CHECK (sequence > 0),
      CONSTRAINT treatment_plan_items_status_check CHECK (status IN ('PROPOSED','IN_PROGRESS','COMPLETED','CANCELLED'))
    );
    CREATE INDEX treatment_plan_items_plan_idx ON treatment_plan_items (clinic_id, treatment_plan_id, sequence);
    CREATE TRIGGER treatment_plan_items_set_updated_at BEFORE UPDATE ON treatment_plan_items FOR EACH ROW EXECUTE FUNCTION set_updated_at();

    CREATE TABLE follow_up_tasks (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), clinic_id uuid NOT NULL, patient_id uuid NOT NULL,
      source_visit_id uuid NOT NULL, preferred_doctor_id uuid, linked_appointment_id uuid,
      due_date date NOT NULL, reason varchar(1000) NOT NULL, suggested_duration_minutes smallint,
      administrative_note text, status varchar(20) NOT NULL DEFAULT 'OPEN',
      created_by uuid NOT NULL, completed_by uuid, completed_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT follow_up_tasks_patient_fk FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT follow_up_tasks_visit_fk FOREIGN KEY (clinic_id, source_visit_id) REFERENCES visits(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT follow_up_tasks_doctor_fk FOREIGN KEY (clinic_id, preferred_doctor_id) REFERENCES doctor_profiles(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT follow_up_tasks_appointment_fk FOREIGN KEY (clinic_id, linked_appointment_id) REFERENCES appointments(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT follow_up_tasks_created_by_fk FOREIGN KEY (clinic_id, created_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT follow_up_tasks_completed_by_fk FOREIGN KEY (clinic_id, completed_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT follow_up_tasks_clinic_id_unique UNIQUE (clinic_id, id),
      CONSTRAINT follow_up_tasks_source_visit_unique UNIQUE (source_visit_id),
      CONSTRAINT follow_up_tasks_status_check CHECK (status IN ('OPEN','IN_PROGRESS','COMPLETED','CANCELLED')),
      CONSTRAINT follow_up_tasks_duration_check CHECK (suggested_duration_minutes IS NULL OR suggested_duration_minutes BETWEEN 1 AND 720),
      CONSTRAINT follow_up_tasks_completion_check CHECK (
        (status IN ('OPEN','IN_PROGRESS') AND completed_by IS NULL AND completed_at IS NULL)
        OR (status IN ('COMPLETED','CANCELLED') AND completed_by IS NOT NULL AND completed_at IS NOT NULL)
      )
    );
    CREATE INDEX follow_up_tasks_queue_idx ON follow_up_tasks (clinic_id, status, due_date);
    CREATE INDEX follow_up_tasks_patient_idx ON follow_up_tasks (clinic_id, patient_id, created_at DESC);
    CREATE TRIGGER follow_up_tasks_set_updated_at BEFORE UPDATE ON follow_up_tasks FOR EACH ROW EXECUTE FUNCTION set_updated_at();

    CREATE TABLE contact_attempts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), clinic_id uuid NOT NULL, patient_id uuid NOT NULL,
      employee_id uuid NOT NULL, follow_up_task_id uuid, channel varchar(20) NOT NULL,
      result varchar(30) NOT NULL, note text, occurred_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT contact_attempts_patient_fk FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT contact_attempts_employee_fk FOREIGN KEY (clinic_id, employee_id) REFERENCES employees(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT contact_attempts_task_fk FOREIGN KEY (clinic_id, follow_up_task_id) REFERENCES follow_up_tasks(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT contact_attempts_channel_check CHECK (channel IN ('CALL','WHATSAPP')),
      CONSTRAINT contact_attempts_result_check CHECK (result IN ('CONTACTED','NO_ANSWER','BUSY','CALL_BACK_LATER','DECLINED','BOOKED'))
    );
    CREATE INDEX contact_attempts_task_idx ON contact_attempts (clinic_id, follow_up_task_id, occurred_at DESC);
    CREATE INDEX contact_attempts_patient_idx ON contact_attempts (clinic_id, patient_id, occurred_at DESC);

    CREATE TABLE expense_categories (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), clinic_id uuid NOT NULL, name varchar(120) NOT NULL,
      status varchar(20) NOT NULL DEFAULT 'ACTIVE', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT expense_categories_clinic_fk FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE RESTRICT,
      CONSTRAINT expense_categories_clinic_id_unique UNIQUE (clinic_id, id),
      CONSTRAINT expense_categories_name_unique UNIQUE (clinic_id, name),
      CONSTRAINT expense_categories_status_check CHECK (status IN ('ACTIVE','INACTIVE'))
    );
    CREATE INDEX expense_categories_status_idx ON expense_categories (clinic_id, status, name);
    CREATE TRIGGER expense_categories_set_updated_at BEFORE UPDATE ON expense_categories FOR EACH ROW EXECUTE FUNCTION set_updated_at();
  `);

  const clinics = await knex("clinics").select("id");
  for (const clinic of clinics) {
    for (const name of expenseCategories) {
      await knex("expense_categories").insert({ clinic_id: clinic.id, name }).onConflict(["clinic_id", "name"]).ignore();
    }
    for (const name of additionalServices) {
      const exists = await knex("services").where({ clinic_id: clinic.id }).whereRaw("lower(name) = lower(?)", [name]).first();
      if (!exists) await knex("services").insert({ clinic_id: clinic.id, name, reference_price: "200.00", status: "ACTIVE" });
    }
  }

  await knex.schema.alterTable("expenses", (table) => table.uuid("category_id"));
  await knex.raw(`
    UPDATE expenses
    SET category_id = expense_categories.id
    FROM expense_categories
    WHERE expense_categories.clinic_id = expenses.clinic_id AND expense_categories.name = 'أخرى';
    ALTER TABLE expenses ALTER COLUMN category_id SET NOT NULL;
    ALTER TABLE expenses ADD CONSTRAINT expenses_category_fk
      FOREIGN KEY (clinic_id, category_id) REFERENCES expense_categories(clinic_id, id) ON DELETE RESTRICT;
    CREATE INDEX expenses_category_day_idx ON expenses (clinic_id, category_id, occurred_at);
  `);

  for (const code of permissions) {
    await knex("permissions").insert({ id: knex.raw("gen_random_uuid()"), code, description: code, is_active: true })
      .onConflict("code").merge({ description: code, is_active: true });
  }
  const [roles, permissionRows] = await Promise.all([
    knex("roles").select("id", "clinic_id", "code").whereIn("code", Object.keys(roleMappings)),
    knex("permissions").select("id", "code").whereIn("code", permissions),
  ]);
  const ids = Object.fromEntries(permissionRows.map((row) => [row.code, row.id]));
  const assignments = roles.flatMap((role) => roleMappings[role.code].map((code) => ({ clinic_id: role.clinic_id, role_id: role.id, permission_id: ids[code] })));
  if (assignments.length) await knex("role_permissions").insert(assignments).onConflict(["role_id", "permission_id"]).ignore();
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  const ids = (await knex("permissions").select("id").whereIn("code", permissions)).map((row) => row.id);
  if (ids.length) {
    await knex("role_permissions").whereIn("permission_id", ids).delete();
    await knex("permissions").whereIn("id", ids).delete();
  }
  await knex.raw("DROP INDEX IF EXISTS expenses_category_day_idx; ALTER TABLE expenses DROP CONSTRAINT IF EXISTS expenses_category_fk;");
  await knex.schema.alterTable("expenses", (table) => table.dropColumn("category_id"));
  for (const table of ["expense_categories", "contact_attempts", "follow_up_tasks", "treatment_plan_items", "treatment_plans"]) await knex.schema.dropTable(table);
  await knex.schema.alterTable("visits", (table) => table.dropColumn("follow_up_reason"));
  await knex.raw(`
    ALTER TABLE appointments DROP CONSTRAINT appointments_purpose_check;
    ALTER TABLE appointments ADD CONSTRAINT appointments_purpose_check
      CHECK (purpose IN ('CONSULTATION','FOLLOW_UP','TREATMENT_SESSION','ORTHODONTIC_FOLLOW_UP','EMERGENCY','OTHER'));
  `);
};
