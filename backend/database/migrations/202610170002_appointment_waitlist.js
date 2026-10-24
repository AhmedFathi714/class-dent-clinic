const permissions = ['waitlist.view', 'waitlist.manage', 'waitlist.contact']
const mappings = {
  OWNER: permissions,
  RECEPTION: permissions,
  CALL_CENTER: permissions,
  DOCTOR: [],
}

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    CREATE TABLE appointment_waitlist_requests (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      branch_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      purpose varchar(40) NOT NULL,
      duration_minutes smallint NOT NULL,
      required_doctor_id uuid,
      current_appointment_id uuid,
      desired_from date NOT NULL,
      desired_to date NOT NULL,
      eligible_weekdays jsonb NOT NULL DEFAULT '[]'::jsonb,
      eligible_time_periods jsonb NOT NULL DEFAULT '[]'::jsonb,
      administrative_note text,
      status varchar(20) NOT NULL DEFAULT 'OPEN',
      offered_start_at timestamptz,
      offer_expires_at timestamptz,
      booked_appointment_id uuid,
      version integer NOT NULL DEFAULT 1,
      idempotency_key varchar(120) NOT NULL,
      created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      closed_by uuid,
      closed_at timestamptz,
      CONSTRAINT appointment_waitlist_branch_fk FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT appointment_waitlist_patient_fk FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT appointment_waitlist_doctor_fk FOREIGN KEY (clinic_id, required_doctor_id) REFERENCES doctor_profiles(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT appointment_waitlist_current_appointment_fk FOREIGN KEY (clinic_id, current_appointment_id) REFERENCES appointments(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT appointment_waitlist_booked_appointment_fk FOREIGN KEY (clinic_id, booked_appointment_id) REFERENCES appointments(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT appointment_waitlist_creator_fk FOREIGN KEY (clinic_id, created_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT appointment_waitlist_closer_fk FOREIGN KEY (clinic_id, closed_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT appointment_waitlist_clinic_id_unique UNIQUE (clinic_id, id),
      CONSTRAINT appointment_waitlist_retry_unique UNIQUE (clinic_id, idempotency_key),
      CONSTRAINT appointment_waitlist_purpose_check CHECK (purpose IN ('FIRST_VISIT','CONSULTATION','FOLLOW_UP','TREATMENT_SESSION','ORTHODONTIC_FOLLOW_UP','EMERGENCY','OTHER')),
      CONSTRAINT appointment_waitlist_duration_check CHECK (duration_minutes BETWEEN 1 AND 720),
      CONSTRAINT appointment_waitlist_date_check CHECK (desired_to >= desired_from),
      CONSTRAINT appointment_waitlist_weekdays_check CHECK (jsonb_typeof(eligible_weekdays) = 'array'),
      CONSTRAINT appointment_waitlist_periods_check CHECK (jsonb_typeof(eligible_time_periods) = 'array'),
      CONSTRAINT appointment_waitlist_status_check CHECK (status IN ('OPEN','OFFERED','BOOKED','WITHDRAWN','EXPIRED')),
      CONSTRAINT appointment_waitlist_version_check CHECK (version > 0),
      CONSTRAINT appointment_waitlist_state_shape_check CHECK (
        (status = 'OPEN' AND offered_start_at IS NULL AND offer_expires_at IS NULL AND booked_appointment_id IS NULL AND closed_at IS NULL)
        OR (status = 'OFFERED' AND offered_start_at IS NOT NULL AND offer_expires_at IS NOT NULL AND booked_appointment_id IS NULL AND closed_at IS NULL)
        OR (status = 'BOOKED' AND booked_appointment_id IS NOT NULL AND closed_by IS NOT NULL AND closed_at IS NOT NULL)
        OR (status IN ('WITHDRAWN','EXPIRED') AND booked_appointment_id IS NULL AND closed_by IS NOT NULL AND closed_at IS NOT NULL)
      )
    );
    CREATE INDEX appointment_waitlist_match_idx ON appointment_waitlist_requests (clinic_id, branch_id, status, desired_from, desired_to, created_at, id);
    CREATE INDEX appointment_waitlist_patient_idx ON appointment_waitlist_requests (clinic_id, patient_id, created_at DESC);
    CREATE TRIGGER appointment_waitlist_set_updated_at BEFORE UPDATE ON appointment_waitlist_requests FOR EACH ROW EXECUTE FUNCTION set_updated_at();

    CREATE TABLE appointment_waitlist_contact_history (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      waitlist_request_id uuid NOT NULL,
      actor_user_id uuid NOT NULL,
      action varchar(30) NOT NULL,
      safe_note text,
      occurred_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT appointment_waitlist_history_request_fk FOREIGN KEY (clinic_id, waitlist_request_id) REFERENCES appointment_waitlist_requests(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT appointment_waitlist_history_actor_fk FOREIGN KEY (clinic_id, actor_user_id) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT appointment_waitlist_history_action_check CHECK (action IN ('CREATED','OFFERED','CONTACTED','DECLINED','BOOKED','WITHDRAWN','EXPIRED'))
    );
    CREATE INDEX appointment_waitlist_history_idx ON appointment_waitlist_contact_history (clinic_id, waitlist_request_id, occurred_at, id);
  `)
  for (const code of permissions) await knex('permissions').insert({ id: knex.raw('gen_random_uuid()'), code, description: code, is_active: true }).onConflict('code').merge({ description: code, is_active: true })
  const permissionRows = await knex('permissions').select('id', 'code').whereIn('code', permissions)
  const permissionId = Object.fromEntries(permissionRows.map((row) => [row.code, row.id]))
  const roles = await knex('roles').select('id', 'clinic_id', 'code').whereIn('code', Object.keys(mappings))
  const assignments = roles.flatMap((role) => mappings[role.code].map((code) => ({ clinic_id: role.clinic_id, role_id: role.id, permission_id: permissionId[code] })))
  if (assignments.length) await knex('role_permissions').insert(assignments).onConflict(['role_id', 'permission_id']).ignore()
}

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  const rows = await knex('appointment_waitlist_requests').count({ count: '*' }).first()
  if (Number(rows?.count ?? 0)) throw new Error('Cannot remove appointment waitlist history')
  await knex.schema.dropTable('appointment_waitlist_contact_history')
  await knex.schema.dropTable('appointment_waitlist_requests')
  const ids = (await knex('permissions').select('id').whereIn('code', permissions)).map((row) => row.id)
  if (ids.length) await knex('role_permissions').whereIn('permission_id', ids).delete()
  if (ids.length) await knex('permissions').whereIn('id', ids).delete()
}
