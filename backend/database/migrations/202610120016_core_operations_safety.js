const permissions = ["appointments.communication.view", "appointments.communication.manage", "cash_day.open", "cash_day.reopen"];
/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    CREATE TABLE appointment_communications (
      appointment_id uuid PRIMARY KEY, clinic_id uuid NOT NULL,
      status varchar(40) NOT NULL DEFAULT 'NOT_CONTACTED', note text,
      updated_by uuid NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT appointment_communications_appointment_fk FOREIGN KEY (clinic_id, appointment_id) REFERENCES appointments(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT appointment_communications_actor_fk FOREIGN KEY (clinic_id, updated_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT appointment_communications_status_check CHECK (status IN ('NOT_CONTACTED','CONFIRMED_BY_PATIENT','NO_ANSWER','RESCHEDULE_REQUESTED','CANCEL_REQUESTED'))
    );
    CREATE INDEX appointment_communications_status_idx ON appointment_communications (clinic_id, status, updated_at);

    ALTER TABLE follow_up_tasks ALTER COLUMN source_visit_id DROP NOT NULL;
    ALTER TABLE follow_up_tasks ADD COLUMN source_appointment_id uuid;
    ALTER TABLE follow_up_tasks ADD COLUMN reason_type varchar(30) NOT NULL DEFAULT 'CLINICAL_RECOMMENDATION';
    ALTER TABLE follow_up_tasks ADD CONSTRAINT follow_up_tasks_source_appointment_fk FOREIGN KEY (clinic_id, source_appointment_id) REFERENCES appointments(clinic_id, id) ON DELETE RESTRICT;
    ALTER TABLE follow_up_tasks ADD CONSTRAINT follow_up_tasks_source_required_check CHECK (source_visit_id IS NOT NULL OR source_appointment_id IS NOT NULL);
    ALTER TABLE follow_up_tasks ADD CONSTRAINT follow_up_tasks_reason_type_check CHECK (reason_type IN ('CLINICAL_RECOMMENDATION','NO_SHOW'));
    CREATE UNIQUE INDEX follow_up_tasks_source_appointment_unique ON follow_up_tasks (source_appointment_id) WHERE source_appointment_id IS NOT NULL;

    ALTER TABLE contact_attempts ADD COLUMN no_show_reason varchar(40);
    ALTER TABLE contact_attempts ADD COLUMN rebook_result varchar(30);
    ALTER TABLE contact_attempts ADD CONSTRAINT contact_attempts_no_show_reason_check CHECK (no_show_reason IS NULL OR no_show_reason IN ('FORGOT','EMERGENCY','TIME_NOT_SUITABLE','TRANSPORTATION','COST','NO_LONGER_NEEDED','OTHER'));
    ALTER TABLE contact_attempts ADD CONSTRAINT contact_attempts_rebook_result_check CHECK (rebook_result IS NULL OR rebook_result IN ('NOT_APPLICABLE','BOOKED','DECLINED','PENDING'));

    ALTER TABLE cash_days DROP CONSTRAINT cash_days_close_check;
    ALTER TABLE cash_days ADD COLUMN opened_by uuid;
    ALTER TABLE cash_days ADD COLUMN opened_at timestamptz;
    ALTER TABLE cash_days ADD COLUMN reopened_by uuid;
    ALTER TABLE cash_days ADD COLUMN reopened_at timestamptz;
    ALTER TABLE cash_days ADD COLUMN reopen_reason text;
    UPDATE cash_days SET opened_by=closed_by, opened_at=created_at WHERE opened_by IS NULL;
    ALTER TABLE cash_days ALTER COLUMN opened_by SET NOT NULL;
    ALTER TABLE cash_days ALTER COLUMN opened_at SET NOT NULL;
    ALTER TABLE cash_days ADD CONSTRAINT cash_days_opened_by_fk FOREIGN KEY (clinic_id, opened_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT;
    ALTER TABLE cash_days ADD CONSTRAINT cash_days_reopened_by_fk FOREIGN KEY (clinic_id, reopened_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT;
    ALTER TABLE cash_days ADD CONSTRAINT cash_days_close_check CHECK ((status='OPEN' AND closed_by IS NULL AND closed_at IS NULL) OR (status='CLOSED' AND closed_by IS NOT NULL AND closed_at IS NOT NULL));
  `);
  for (const code of permissions) await knex("permissions").insert({ id: knex.raw("gen_random_uuid()"), code, description: code, is_active: true }).onConflict("code").merge({ description: code, is_active: true });
  const rows = await knex("permissions").select("id", "code").whereIn("code", permissions); const ids = Object.fromEntries(rows.map(r => [r.code, r.id])); const roles = await knex("roles").select("id", "clinic_id", "code").whereIn("code", ["OWNER","RECEPTION","CALL_CENTER"]); const map = { OWNER: permissions, RECEPTION: ["appointments.communication.view", "cash_day.open"], CALL_CENTER: ["appointments.communication.view", "appointments.communication.manage"] };
  const assignments = roles.flatMap(role => map[role.code].map(code => ({ clinic_id: role.clinic_id, role_id: role.id, permission_id: ids[code] }))); if (assignments.length) await knex("role_permissions").insert(assignments).onConflict(["role_id","permission_id"]).ignore();
  const cashCreate = await knex("permissions").select("id").where({ code: "cash_movements.create" }).first(); const reception = await knex("roles").select("id").where({ code: "RECEPTION" }); if (cashCreate) await knex("role_permissions").whereIn("role_id", reception.map(r=>r.id)).where({ permission_id: cashCreate.id }).delete();
};
/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.raw(`ALTER TABLE cash_days DROP CONSTRAINT cash_days_close_check; ALTER TABLE cash_days DROP CONSTRAINT cash_days_reopened_by_fk; ALTER TABLE cash_days DROP CONSTRAINT cash_days_opened_by_fk; ALTER TABLE cash_days DROP COLUMN reopen_reason; ALTER TABLE cash_days DROP COLUMN reopened_at; ALTER TABLE cash_days DROP COLUMN reopened_by; ALTER TABLE cash_days DROP COLUMN opened_at; ALTER TABLE cash_days DROP COLUMN opened_by; ALTER TABLE cash_days ADD CONSTRAINT cash_days_close_check CHECK ((status='OPEN' AND closed_by IS NULL AND closed_at IS NULL) OR (status='CLOSED' AND closed_by IS NOT NULL AND closed_at IS NOT NULL)); ALTER TABLE contact_attempts DROP CONSTRAINT contact_attempts_rebook_result_check; ALTER TABLE contact_attempts DROP CONSTRAINT contact_attempts_no_show_reason_check; ALTER TABLE contact_attempts DROP COLUMN rebook_result; ALTER TABLE contact_attempts DROP COLUMN no_show_reason; DROP INDEX follow_up_tasks_source_appointment_unique; ALTER TABLE follow_up_tasks DROP CONSTRAINT follow_up_tasks_reason_type_check; ALTER TABLE follow_up_tasks DROP CONSTRAINT follow_up_tasks_source_required_check; ALTER TABLE follow_up_tasks DROP CONSTRAINT follow_up_tasks_source_appointment_fk; ALTER TABLE follow_up_tasks DROP COLUMN reason_type; ALTER TABLE follow_up_tasks DROP COLUMN source_appointment_id; ALTER TABLE follow_up_tasks ALTER COLUMN source_visit_id SET NOT NULL; DROP TABLE appointment_communications;`);
  const ids=(await knex("permissions").select("id").whereIn("code",permissions)).map(r=>r.id);if(ids.length){await knex("role_permissions").whereIn("permission_id",ids).delete();await knex("permissions").whereIn("id",ids).delete();}
};
