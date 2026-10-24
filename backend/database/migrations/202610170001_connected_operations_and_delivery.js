const permissions = [
  'operations.work.view',
  'operations.work.snooze',
  'communications.view',
  'communications.create',
  'communications.reconcile',
  'communications.preferences.manage',
]

const mappings = {
  OWNER: permissions,
  RECEPTION: ['operations.work.view', 'operations.work.snooze', 'communications.view', 'communications.create', 'communications.preferences.manage'],
  CALL_CENTER: ['operations.work.view', 'operations.work.snooze', 'communications.view', 'communications.create'],
  DOCTOR: ['operations.work.view', 'operations.work.snooze'],
}

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    CREATE TABLE operational_task_snoozes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      user_id uuid NOT NULL,
      source_type varchar(50) NOT NULL,
      source_id uuid NOT NULL,
      source_version varchar(120) NOT NULL,
      snoozed_until timestamptz NOT NULL,
      reason text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT operational_task_snoozes_user_fk FOREIGN KEY (clinic_id, user_id) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT operational_task_snoozes_source_type_check CHECK (source_type IN ('FOLLOW_UP','RECEPTION_HANDOFF','FINANCE_REQUEST','FINANCE_DUE','DOCTOR_WAITING','LOW_STOCK','MESSAGE_FAILURE','LAB_WORK_ORDER','WAITLIST','TREATMENT_REVIEW')),
      CONSTRAINT operational_task_snoozes_reason_check CHECK (length(btrim(reason)) > 0),
      CONSTRAINT operational_task_snoozes_unique UNIQUE (clinic_id, user_id, source_type, source_id)
    );
    CREATE INDEX operational_task_snoozes_resume_idx ON operational_task_snoozes (clinic_id, user_id, snoozed_until);
    CREATE TRIGGER operational_task_snoozes_set_updated_at BEFORE UPDATE ON operational_task_snoozes FOR EACH ROW EXECUTE FUNCTION set_updated_at();

    CREATE TABLE outbound_message_jobs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      branch_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      source_type varchar(40) NOT NULL,
      source_id uuid NOT NULL,
      source_version varchar(120) NOT NULL,
      channel varchar(20) NOT NULL,
      template_code varchar(80) NOT NULL,
      recipient_snapshot varchar(80) NOT NULL,
      consent_basis varchar(80) NOT NULL,
      scheduled_for timestamptz NOT NULL,
      status varchar(40) NOT NULL DEFAULT 'SCHEDULED',
      provider_message_id varchar(180),
      idempotency_key varchar(120) NOT NULL,
      created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT outbound_message_jobs_branch_fk FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT outbound_message_jobs_patient_fk FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT outbound_message_jobs_actor_fk FOREIGN KEY (clinic_id, created_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT outbound_message_jobs_channel_check CHECK (channel IN ('WHATSAPP','SMS','EMAIL')),
      CONSTRAINT outbound_message_jobs_status_check CHECK (status IN ('SCHEDULED','BLOCKED_CONFIGURATION','SUBMITTED','DELIVERED','FAILED','UNKNOWN_RECONCILIATION','CANCELLED')),
      CONSTRAINT outbound_message_jobs_consent_check CHECK (length(btrim(consent_basis)) > 0),
      CONSTRAINT outbound_message_jobs_clinic_id_unique UNIQUE (clinic_id, id),
      CONSTRAINT outbound_message_jobs_retry_unique UNIQUE (clinic_id, idempotency_key),
      CONSTRAINT outbound_message_jobs_source_unique UNIQUE (clinic_id, source_type, source_id, source_version, channel, template_code)
    );
    CREATE INDEX outbound_message_jobs_due_idx ON outbound_message_jobs (clinic_id, status, scheduled_for, id);
    CREATE INDEX outbound_message_jobs_patient_idx ON outbound_message_jobs (clinic_id, patient_id, created_at DESC);
    CREATE TRIGGER outbound_message_jobs_set_updated_at BEFORE UPDATE ON outbound_message_jobs FOR EACH ROW EXECUTE FUNCTION set_updated_at();

    CREATE TABLE patient_communication_preferences (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      channel varchar(20) NOT NULL,
      consent_status varchar(20) NOT NULL DEFAULT 'UNKNOWN',
      consent_source varchar(120),
      reason text,
      updated_by uuid NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT patient_communication_preferences_patient_fk FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_communication_preferences_actor_fk FOREIGN KEY (clinic_id, updated_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_communication_preferences_channel_check CHECK (channel IN ('WHATSAPP','SMS','EMAIL')),
      CONSTRAINT patient_communication_preferences_status_check CHECK (consent_status IN ('UNKNOWN','OPTED_IN','OPTED_OUT')),
      CONSTRAINT patient_communication_preferences_unique UNIQUE (clinic_id, patient_id, channel)
    );

    CREATE TABLE outbound_message_events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      job_id uuid NOT NULL,
      event_type varchar(40) NOT NULL,
      provider_event_id varchar(180),
      safe_reason varchar(240),
      occurred_at timestamptz NOT NULL DEFAULT now(),
      recorded_by uuid,
      CONSTRAINT outbound_message_events_job_fk FOREIGN KEY (clinic_id, job_id) REFERENCES outbound_message_jobs(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT outbound_message_events_actor_fk FOREIGN KEY (clinic_id, recorded_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT outbound_message_events_type_check CHECK (event_type IN ('SCHEDULED','BLOCKED_CONFIGURATION','SUBMITTED','DELIVERED','FAILED','UNKNOWN_RECONCILIATION','CANCELLED')),
      CONSTRAINT outbound_message_events_provider_unique UNIQUE (clinic_id, provider_event_id)
    );
    CREATE INDEX outbound_message_events_job_idx ON outbound_message_events (clinic_id, job_id, occurred_at, id);
  `)

  for (const code of permissions) {
    await knex('permissions').insert({ id: knex.raw('gen_random_uuid()'), code, description: code, is_active: true }).onConflict('code').merge({ description: code, is_active: true })
  }
  const permissionRows = await knex('permissions').select('id', 'code').whereIn('code', permissions)
  const permissionId = Object.fromEntries(permissionRows.map((row) => [row.code, row.id]))
  const roles = await knex('roles').select('id', 'clinic_id', 'code').whereIn('code', Object.keys(mappings))
  const assignments = roles.flatMap((role) => mappings[role.code].map((code) => ({ clinic_id: role.clinic_id, role_id: role.id, permission_id: permissionId[code] })))
  if (assignments.length) await knex('role_permissions').insert(assignments).onConflict(['role_id', 'permission_id']).ignore()
}

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  const history = await knex('outbound_message_events').count({ count: '*' }).first()
  const jobs = await knex('outbound_message_jobs').count({ count: '*' }).first()
  if (Number(history?.count ?? 0) || Number(jobs?.count ?? 0)) throw new Error('Cannot remove outbound communication history')
  await knex.schema.dropTable('outbound_message_events')
  await knex.schema.dropTable('patient_communication_preferences')
  await knex.schema.dropTable('outbound_message_jobs')
  await knex.schema.dropTable('operational_task_snoozes')
  const ids = (await knex('permissions').select('id').whereIn('code', permissions)).map((row) => row.id)
  if (ids.length) await knex('role_permissions').whereIn('permission_id', ids).delete()
  if (ids.length) await knex('permissions').whereIn('id', ids).delete()
}
