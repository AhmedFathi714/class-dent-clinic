const permissions = [
  'laboratory.view', 'laboratory.manage', 'laboratory.review',
  'patient_links.manage',
]
const mappings = {
  OWNER: permissions,
  RECEPTION: ['laboratory.view', 'laboratory.manage', 'patient_links.manage'],
  CALL_CENTER: [],
  DOCTOR: ['laboratory.view', 'laboratory.review'],
}

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    CREATE TABLE laboratory_work_orders (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      branch_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      doctor_id uuid NOT NULL,
      supplier_id uuid NOT NULL,
      orthodontic_case_id uuid,
      visit_id uuid,
      service_line_id uuid,
      work_description varchar(1000) NOT NULL,
      expected_date date,
      status varchar(30) NOT NULL DEFAULT 'DRAFT',
      version integer NOT NULL DEFAULT 1,
      idempotency_key varchar(120) NOT NULL,
      created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT laboratory_work_orders_branch_fk FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT laboratory_work_orders_patient_fk FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT laboratory_work_orders_doctor_fk FOREIGN KEY (clinic_id, doctor_id) REFERENCES doctor_profiles(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT laboratory_work_orders_supplier_fk FOREIGN KEY (clinic_id, supplier_id) REFERENCES suppliers(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT laboratory_work_orders_case_fk FOREIGN KEY (clinic_id, orthodontic_case_id) REFERENCES orthodontic_cases(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT laboratory_work_orders_visit_fk FOREIGN KEY (clinic_id, visit_id) REFERENCES visits(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT laboratory_work_orders_service_line_fk FOREIGN KEY (service_line_id) REFERENCES visit_service_lines(id) ON DELETE RESTRICT,
      CONSTRAINT laboratory_work_orders_actor_fk FOREIGN KEY (clinic_id, created_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT laboratory_work_orders_clinic_id_unique UNIQUE (clinic_id, id),
      CONSTRAINT laboratory_work_orders_retry_unique UNIQUE (clinic_id, idempotency_key),
      CONSTRAINT laboratory_work_orders_description_check CHECK (length(btrim(work_description)) > 0),
      CONSTRAINT laboratory_work_orders_status_check CHECK (status IN ('DRAFT','REQUESTED','SENT','RECEIVED','AWAITING_CLINICAL_REVIEW','ACCEPTED_READY','RETURNED_REMAKE','COMPLETED','CANCELLED')),
      CONSTRAINT laboratory_work_orders_version_check CHECK (version > 0)
    );
    CREATE INDEX laboratory_work_orders_queue_idx ON laboratory_work_orders (clinic_id, branch_id, status, expected_date, id);
    CREATE INDEX laboratory_work_orders_patient_idx ON laboratory_work_orders (clinic_id, patient_id, created_at DESC);
    CREATE TRIGGER laboratory_work_orders_set_updated_at BEFORE UPDATE ON laboratory_work_orders FOR EACH ROW EXECUTE FUNCTION set_updated_at();

    CREATE TABLE laboratory_work_order_events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      work_order_id uuid NOT NULL,
      from_status varchar(30),
      to_status varchar(30) NOT NULL,
      safe_note text,
      actor_user_id uuid NOT NULL,
      occurred_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT laboratory_work_order_events_order_fk FOREIGN KEY (clinic_id, work_order_id) REFERENCES laboratory_work_orders(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT laboratory_work_order_events_actor_fk FOREIGN KEY (clinic_id, actor_user_id) REFERENCES users(clinic_id, id) ON DELETE RESTRICT
    );
    CREATE INDEX laboratory_work_order_events_order_idx ON laboratory_work_order_events (clinic_id, work_order_id, occurred_at, id);

    CREATE TABLE patient_action_links (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      appointment_id uuid,
      purpose varchar(40) NOT NULL,
      resource_version integer NOT NULL,
      token_hash char(64) NOT NULL,
      token_hint varchar(12) NOT NULL,
      status varchar(20) NOT NULL DEFAULT 'ACTIVE',
      expires_at timestamptz NOT NULL,
      revoked_at timestamptz,
      consumed_at timestamptz,
      created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      CONSTRAINT patient_action_links_patient_fk FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_action_links_appointment_fk FOREIGN KEY (clinic_id, appointment_id) REFERENCES appointments(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_action_links_actor_fk FOREIGN KEY (clinic_id, created_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_action_links_clinic_id_unique UNIQUE (clinic_id, id),
      CONSTRAINT patient_action_links_token_unique UNIQUE (token_hash),
      CONSTRAINT patient_action_links_purpose_check CHECK (purpose IN ('APPOINTMENT_CONFIRMATION','APPOINTMENT_CHANGE_REQUEST','PATIENT_INTAKE','REVIEW_SUBMISSION','HOSTED_PAYMENT_REQUEST')),
      CONSTRAINT patient_action_links_status_check CHECK (status IN ('ACTIVE','USED','REVOKED','EXPIRED')),
      CONSTRAINT patient_action_links_resource_version_check CHECK (resource_version > 0),
      CONSTRAINT patient_action_links_shape_check CHECK ((status = 'ACTIVE' AND revoked_at IS NULL AND consumed_at IS NULL) OR (status = 'USED' AND consumed_at IS NOT NULL) OR (status = 'REVOKED' AND revoked_at IS NOT NULL) OR status = 'EXPIRED')
    );
    CREATE INDEX patient_action_links_patient_idx ON patient_action_links (clinic_id, patient_id, created_at DESC);
    CREATE INDEX patient_action_links_expiry_idx ON patient_action_links (status, expires_at);

    CREATE TABLE patient_action_link_events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      link_id uuid NOT NULL,
      action varchar(40) NOT NULL,
      occurred_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT patient_action_link_events_link_fk FOREIGN KEY (clinic_id, link_id) REFERENCES patient_action_links(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_action_link_events_action_check CHECK (action IN ('CREATED','PREVIEWED','CONFIRMED','CHANGE_REQUESTED','INTAKE_SUBMITTED','REVIEW_SUBMITTED','REVOKED','EXPIRED'))
    );
    CREATE INDEX patient_action_link_events_link_idx ON patient_action_link_events (clinic_id, link_id, occurred_at, id);

    CREATE TABLE patient_action_link_submissions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      link_id uuid NOT NULL,
      submission_type varchar(30) NOT NULL,
      status varchar(30) NOT NULL DEFAULT 'PATIENT_PROVIDED',
      payload jsonb NOT NULL,
      submitted_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT patient_action_link_submissions_link_fk FOREIGN KEY (clinic_id, link_id) REFERENCES patient_action_links(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_action_link_submissions_link_unique UNIQUE (link_id),
      CONSTRAINT patient_action_link_submissions_type_check CHECK (submission_type IN ('PATIENT_INTAKE','REVIEW_SUBMISSION')),
      CONSTRAINT patient_action_link_submissions_status_check CHECK (status IN ('PATIENT_PROVIDED','REVIEWED','REJECTED'))
    );

    ALTER TABLE appointment_communications ALTER COLUMN updated_by DROP NOT NULL;
    ALTER TABLE appointment_communications ADD COLUMN source varchar(20) NOT NULL DEFAULT 'STAFF';
    ALTER TABLE appointment_communications ADD COLUMN patient_action_link_id uuid;
    ALTER TABLE appointment_communications ADD CONSTRAINT appointment_communications_patient_link_fk FOREIGN KEY (clinic_id, patient_action_link_id) REFERENCES patient_action_links(clinic_id, id) ON DELETE RESTRICT;
    ALTER TABLE appointment_communications ADD CONSTRAINT appointment_communications_source_check CHECK (source IN ('STAFF','PATIENT_LINK'));
    ALTER TABLE appointment_communications ADD CONSTRAINT appointment_communications_actor_shape_check CHECK ((source = 'STAFF' AND updated_by IS NOT NULL AND patient_action_link_id IS NULL) OR (source = 'PATIENT_LINK' AND updated_by IS NULL AND patient_action_link_id IS NOT NULL));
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
  const [lab, links] = await Promise.all([
    knex('laboratory_work_orders').count({ count: '*' }).first(),
    knex('patient_action_links').count({ count: '*' }).first(),
  ])
  if (Number(lab?.count ?? 0) || Number(links?.count ?? 0)) throw new Error('Cannot remove laboratory or patient-link history')
  await knex.raw(`
    ALTER TABLE appointment_communications DROP CONSTRAINT appointment_communications_actor_shape_check;
    ALTER TABLE appointment_communications DROP CONSTRAINT appointment_communications_source_check;
    ALTER TABLE appointment_communications DROP CONSTRAINT appointment_communications_patient_link_fk;
    ALTER TABLE appointment_communications DROP COLUMN patient_action_link_id;
    ALTER TABLE appointment_communications DROP COLUMN source;
    ALTER TABLE appointment_communications ALTER COLUMN updated_by SET NOT NULL;
  `)
  await knex.schema.dropTable('patient_action_link_submissions')
  await knex.schema.dropTable('patient_action_link_events')
  await knex.schema.dropTable('patient_action_links')
  await knex.schema.dropTable('laboratory_work_order_events')
  await knex.schema.dropTable('laboratory_work_orders')
  const ids = (await knex('permissions').select('id').whereIn('code', permissions)).map((row) => row.id)
  if (ids.length) await knex('role_permissions').whereIn('permission_id', ids).delete()
  if (ids.length) await knex('permissions').whereIn('id', ids).delete()
}
