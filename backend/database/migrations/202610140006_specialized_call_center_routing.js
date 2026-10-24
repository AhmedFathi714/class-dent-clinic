const permissions = ["followups.assign", "followups.request"];

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    CREATE TABLE call_center_specialization_assignments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      branch_id uuid NOT NULL,
      specialization varchar(40) NOT NULL,
      employee_id uuid NOT NULL,
      created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT call_center_assignments_branch_fk
        FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT call_center_assignments_employee_fk
        FOREIGN KEY (clinic_id, employee_id) REFERENCES employees(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT call_center_assignments_actor_fk
        FOREIGN KEY (clinic_id, created_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT call_center_assignments_scope_unique UNIQUE (clinic_id, branch_id, specialization),
      CONSTRAINT call_center_assignments_specialization_check
        CHECK (specialization IN ('ORTHODONTICS','PROSTHODONTICS_OTHER'))
    );
    CREATE INDEX call_center_assignments_employee_idx
      ON call_center_specialization_assignments (clinic_id, employee_id, specialization);
    CREATE TRIGGER call_center_specialization_assignments_set_updated_at
      BEFORE UPDATE ON call_center_specialization_assignments
      FOR EACH ROW EXECUTE FUNCTION set_updated_at();

    ALTER TABLE visits
      ADD COLUMN follow_up_specialization varchar(40),
      ADD COLUMN follow_up_booking_purpose varchar(40),
      ADD COLUMN follow_up_preferred_time_minutes smallint,
      ADD CONSTRAINT visits_follow_up_specialization_check
        CHECK (follow_up_specialization IS NULL OR follow_up_specialization IN ('ORTHODONTICS','PROSTHODONTICS_OTHER')),
      ADD CONSTRAINT visits_follow_up_booking_purpose_check
        CHECK (follow_up_booking_purpose IS NULL OR follow_up_booking_purpose IN ('FIRST_VISIT','CONSULTATION','FOLLOW_UP','TREATMENT_SESSION','ORTHODONTIC_FOLLOW_UP','EMERGENCY','OTHER')),
      ADD CONSTRAINT visits_follow_up_preferred_time_check
        CHECK (follow_up_preferred_time_minutes IS NULL OR follow_up_preferred_time_minutes BETWEEN 0 AND 1439);

    ALTER TABLE follow_up_tasks
      ADD COLUMN branch_id uuid,
      ADD COLUMN specialization varchar(40),
      ADD COLUMN assigned_employee_id uuid,
      ADD COLUMN orthodontic_case_id uuid,
      ADD COLUMN booking_purpose varchar(40),
      ADD COLUMN preferred_time_minutes smallint,
      ADD COLUMN requested_by uuid,
      ADD COLUMN request_source varchar(30),
      ADD CONSTRAINT follow_up_tasks_branch_fk
        FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      ADD CONSTRAINT follow_up_tasks_assignee_fk
        FOREIGN KEY (clinic_id, assigned_employee_id) REFERENCES employees(clinic_id, id) ON DELETE RESTRICT,
      ADD CONSTRAINT follow_up_tasks_orthodontic_case_fk
        FOREIGN KEY (clinic_id, orthodontic_case_id) REFERENCES orthodontic_cases(clinic_id, id) ON DELETE RESTRICT,
      ADD CONSTRAINT follow_up_tasks_requester_fk
        FOREIGN KEY (clinic_id, requested_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      ADD CONSTRAINT follow_up_tasks_specialization_check
        CHECK (specialization IS NULL OR specialization IN ('ORTHODONTICS','PROSTHODONTICS_OTHER')),
      ADD CONSTRAINT follow_up_tasks_booking_purpose_check
        CHECK (booking_purpose IS NULL OR booking_purpose IN ('FIRST_VISIT','CONSULTATION','FOLLOW_UP','TREATMENT_SESSION','ORTHODONTIC_FOLLOW_UP','EMERGENCY','OTHER')),
      ADD CONSTRAINT follow_up_tasks_preferred_time_check
        CHECK (preferred_time_minutes IS NULL OR preferred_time_minutes BETWEEN 0 AND 1439),
      ADD CONSTRAINT follow_up_tasks_request_source_check
        CHECK (request_source IS NULL OR request_source IN ('DOCTOR_RECOMMENDATION','RECEPTION_REQUEST','NO_SHOW','LEFT_BEFORE_SEEN'));

    UPDATE follow_up_tasks task
    SET branch_id = source.branch_id,
        specialization = CASE WHEN source.purpose = 'ORTHODONTIC_FOLLOW_UP' THEN 'ORTHODONTICS' ELSE 'PROSTHODONTICS_OTHER' END,
        orthodontic_case_id = CASE WHEN source.purpose = 'ORTHODONTIC_FOLLOW_UP' THEN source.orthodontic_case_id ELSE NULL END,
        booking_purpose = CASE WHEN source.purpose = 'ORTHODONTIC_FOLLOW_UP' THEN 'ORTHODONTIC_FOLLOW_UP' ELSE 'FOLLOW_UP' END,
        preferred_time_minutes = source.preferred_time_minutes,
        request_source = CASE task.reason_type WHEN 'NO_SHOW' THEN 'NO_SHOW' WHEN 'LEFT_BEFORE_SEEN' THEN 'LEFT_BEFORE_SEEN' ELSE 'DOCTOR_RECOMMENDATION' END
    FROM (
      SELECT task_source.id,
             COALESCE(visit.branch_id, appointment.branch_id) AS branch_id,
             COALESCE(source_appointment.purpose, appointment.purpose) AS purpose,
             orthodontic_case.id AS orthodontic_case_id,
             (extract(hour from COALESCE(source_appointment.planned_start_at, appointment.planned_start_at) AT TIME ZONE clinic.timezone)::integer * 60
               + extract(minute from COALESCE(source_appointment.planned_start_at, appointment.planned_start_at) AT TIME ZONE clinic.timezone)::integer) AS preferred_time_minutes
      FROM follow_up_tasks task_source
      JOIN clinics clinic ON clinic.id = task_source.clinic_id
      LEFT JOIN visits visit ON visit.id = task_source.source_visit_id AND visit.clinic_id = task_source.clinic_id
      LEFT JOIN appointments source_appointment ON source_appointment.id = visit.appointment_id AND source_appointment.clinic_id = task_source.clinic_id
      LEFT JOIN appointments appointment ON appointment.id = task_source.source_appointment_id AND appointment.clinic_id = task_source.clinic_id
      LEFT JOIN orthodontic_cases orthodontic_case ON orthodontic_case.clinic_id = task_source.clinic_id AND orthodontic_case.patient_id = task_source.patient_id AND orthodontic_case.status = 'ACTIVE'
    ) source
    WHERE source.id = task.id;

    ALTER TABLE follow_up_tasks
      ALTER COLUMN branch_id SET NOT NULL,
      ALTER COLUMN specialization SET NOT NULL,
      ALTER COLUMN booking_purpose SET NOT NULL,
      ALTER COLUMN request_source SET NOT NULL;

    ALTER TABLE follow_up_tasks DROP CONSTRAINT follow_up_tasks_reason_type_check;
    ALTER TABLE follow_up_tasks ADD CONSTRAINT follow_up_tasks_reason_type_check
      CHECK (reason_type IN ('CLINICAL_RECOMMENDATION','NO_SHOW','LEFT_BEFORE_SEEN','RECEPTION_REQUEST'));
    ALTER TABLE follow_up_tasks DROP CONSTRAINT follow_up_tasks_source_required_check;
    ALTER TABLE follow_up_tasks ADD CONSTRAINT follow_up_tasks_source_required_check
      CHECK (source_visit_id IS NOT NULL OR source_appointment_id IS NOT NULL OR reason_type = 'RECEPTION_REQUEST');

    CREATE INDEX follow_up_tasks_assignment_queue_idx
      ON follow_up_tasks (clinic_id, assigned_employee_id, branch_id, status, due_date);
    CREATE INDEX follow_up_tasks_unassigned_idx
      ON follow_up_tasks (clinic_id, branch_id, specialization, due_date)
      WHERE assigned_employee_id IS NULL AND status IN ('OPEN','IN_PROGRESS');
  `);

  for (const code of permissions) {
    await knex("permissions").insert({ id: knex.raw("gen_random_uuid()"), code, description: code, is_active: true }).onConflict("code").merge({ description: code, is_active: true });
  }
  const permissionRows = await knex("permissions").select("id", "code").whereIn("code", permissions);
  const permissionId = Object.fromEntries(permissionRows.map((row) => [row.code, row.id]));
  const roles = await knex("roles").select("id", "clinic_id", "code").whereIn("code", ["OWNER", "RECEPTION"]);
  const mappings = roles.flatMap((role) => {
    const codes = role.code === "OWNER" ? permissions : ["followups.request"];
    return codes.map((code) => ({ clinic_id: role.clinic_id, role_id: role.id, permission_id: permissionId[code] }));
  });
  if (mappings.length) await knex("role_permissions").insert(mappings).onConflict(["role_id", "permission_id"]).ignore();
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  const activeRequests = await knex("follow_up_tasks").where({ reason_type: "RECEPTION_REQUEST" }).count({ count: "id" }).first();
  if (Number(activeRequests?.count ?? 0) > 0) throw new Error("Cannot remove specialized Call Center request history");
  await knex.raw(`
    DROP INDEX IF EXISTS follow_up_tasks_unassigned_idx;
    DROP INDEX IF EXISTS follow_up_tasks_assignment_queue_idx;
    ALTER TABLE follow_up_tasks DROP CONSTRAINT follow_up_tasks_source_required_check;
    ALTER TABLE follow_up_tasks ADD CONSTRAINT follow_up_tasks_source_required_check
      CHECK (source_visit_id IS NOT NULL OR source_appointment_id IS NOT NULL);
    ALTER TABLE follow_up_tasks DROP CONSTRAINT follow_up_tasks_reason_type_check;
    ALTER TABLE follow_up_tasks ADD CONSTRAINT follow_up_tasks_reason_type_check
      CHECK (reason_type IN ('CLINICAL_RECOMMENDATION','NO_SHOW','LEFT_BEFORE_SEEN'));
    ALTER TABLE follow_up_tasks
      DROP CONSTRAINT follow_up_tasks_request_source_check,
      DROP CONSTRAINT follow_up_tasks_preferred_time_check,
      DROP CONSTRAINT follow_up_tasks_booking_purpose_check,
      DROP CONSTRAINT follow_up_tasks_specialization_check,
      DROP CONSTRAINT follow_up_tasks_requester_fk,
      DROP CONSTRAINT follow_up_tasks_orthodontic_case_fk,
      DROP CONSTRAINT follow_up_tasks_assignee_fk,
      DROP CONSTRAINT follow_up_tasks_branch_fk,
      DROP COLUMN request_source,
      DROP COLUMN requested_by,
      DROP COLUMN preferred_time_minutes,
      DROP COLUMN booking_purpose,
      DROP COLUMN orthodontic_case_id,
      DROP COLUMN assigned_employee_id,
      DROP COLUMN specialization,
      DROP COLUMN branch_id;
    ALTER TABLE visits
      DROP CONSTRAINT visits_follow_up_preferred_time_check,
      DROP CONSTRAINT visits_follow_up_booking_purpose_check,
      DROP CONSTRAINT visits_follow_up_specialization_check,
      DROP COLUMN follow_up_preferred_time_minutes,
      DROP COLUMN follow_up_booking_purpose,
      DROP COLUMN follow_up_specialization;
    DROP TABLE call_center_specialization_assignments;
  `);
  const ids = (await knex("permissions").select("id").whereIn("code", permissions)).map((row) => row.id);
  if (ids.length) await knex("role_permissions").whereIn("permission_id", ids).delete();
  await knex("permissions").whereIn("code", permissions).delete();
};
