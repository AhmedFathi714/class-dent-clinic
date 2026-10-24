const permissions = ["appointments.mark_left_before_seen"];

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    ALTER TABLE appointments
      ADD COLUMN quoted_service_id uuid,
      ADD COLUMN quoted_service_name varchar(180),
      ADD COLUMN quoted_amount numeric(12,2),
      ADD COLUMN quoted_at timestamptz,
      ADD COLUMN quoted_by uuid,
      ADD COLUMN quote_source varchar(40),
      ADD COLUMN left_at timestamptz,
      ADD COLUMN left_by uuid,
      ADD COLUMN left_reason varchar(40),
      ADD COLUMN left_note text,
      ADD COLUMN waiting_duration_minutes integer;

    ALTER TABLE appointments
      ADD CONSTRAINT appointments_quote_service_fk
        FOREIGN KEY (clinic_id, quoted_service_id) REFERENCES services(clinic_id, id) ON DELETE RESTRICT,
      ADD CONSTRAINT appointments_quote_actor_fk
        FOREIGN KEY (clinic_id, quoted_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      ADD CONSTRAINT appointments_left_actor_fk
        FOREIGN KEY (clinic_id, left_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      ADD CONSTRAINT appointments_quote_snapshot_check CHECK (
        (quoted_service_id IS NULL AND quoted_service_name IS NULL AND quoted_amount IS NULL AND quoted_at IS NULL AND quoted_by IS NULL AND quote_source IS NULL)
        OR
        (quoted_service_id IS NOT NULL AND quoted_service_name IS NOT NULL AND quoted_amount IS NOT NULL AND quoted_amount >= 0 AND quoted_at IS NOT NULL AND quoted_by IS NOT NULL AND quote_source = 'SERVICE_CATALOG_REFERENCE')
      ),
      ADD CONSTRAINT appointments_left_reason_check CHECK (
        left_reason IS NULL OR left_reason IN ('DOCTOR_DELAY','CANNOT_WAIT','PATIENT_EMERGENCY','PATIENT_REQUEST','BOOKING_ISSUE','OTHER')
      ),
      ADD CONSTRAINT appointments_left_note_check CHECK (left_reason IS DISTINCT FROM 'OTHER' OR nullif(btrim(left_note), '') IS NOT NULL),
      ADD CONSTRAINT appointments_waiting_duration_check CHECK (waiting_duration_minutes IS NULL OR waiting_duration_minutes >= 0);

    ALTER TABLE appointments DROP CONSTRAINT appointments_outcome_check;
    ALTER TABLE appointments ADD CONSTRAINT appointments_outcome_check
      CHECK (outcome IS NULL OR outcome IN ('CANCELLED','NO_SHOW','LEFT_BEFORE_SEEN'));
    ALTER TABLE appointments ADD CONSTRAINT appointments_left_before_seen_check CHECK (
      outcome <> 'LEFT_BEFORE_SEEN' OR (
        journey_state IN ('ARRIVED','WAITING') AND left_at IS NOT NULL AND left_by IS NOT NULL
        AND left_reason IS NOT NULL AND waiting_duration_minutes IS NOT NULL
      )
    );

    ALTER TABLE appointment_history DROP CONSTRAINT appointment_history_event_check;
    ALTER TABLE appointment_history ADD CONSTRAINT appointment_history_event_check
      CHECK (event_type IN ('CREATED','RESCHEDULED','CANCELLED','NO_SHOW','CHECKED_IN','WAITING','LEFT_BEFORE_SEEN','VISIT_STARTED','VISIT_COMPLETED','CHECKOUT_COMPLETED'));

    ALTER TABLE follow_up_tasks DROP CONSTRAINT follow_up_tasks_reason_type_check;
    ALTER TABLE follow_up_tasks ADD CONSTRAINT follow_up_tasks_reason_type_check
      CHECK (reason_type IN ('CLINICAL_RECOMMENDATION','NO_SHOW','LEFT_BEFORE_SEEN'));

    CREATE INDEX appointments_left_before_seen_reporting_idx
      ON appointments (clinic_id, branch_id, left_at DESC)
      WHERE outcome = 'LEFT_BEFORE_SEEN';
  `);

  for (const code of permissions) {
    await knex("permissions").insert({ id: knex.raw("gen_random_uuid()"), code, description: code, is_active: true }).onConflict("code").merge({ description: code, is_active: true });
  }
  const rows = await knex("permissions").select("id", "code").whereIn("code", permissions);
  const permissionIds = Object.fromEntries(rows.map((row) => [row.code, row.id]));
  const roles = await knex("roles").select("id", "clinic_id", "code").whereIn("code", ["OWNER", "RECEPTION"]);
  const mappings = roles.flatMap((role) => permissions.map((code) => ({ clinic_id: role.clinic_id, role_id: role.id, permission_id: permissionIds[code] })));
  if (mappings.length) await knex("role_permissions").insert(mappings).onConflict(["role_id", "permission_id"]).ignore();
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.raw(`
    DROP INDEX IF EXISTS appointments_left_before_seen_reporting_idx;
    ALTER TABLE follow_up_tasks DROP CONSTRAINT follow_up_tasks_reason_type_check;
    ALTER TABLE follow_up_tasks ADD CONSTRAINT follow_up_tasks_reason_type_check
      CHECK (reason_type IN ('CLINICAL_RECOMMENDATION','NO_SHOW'));
    ALTER TABLE appointment_history DROP CONSTRAINT appointment_history_event_check;
    ALTER TABLE appointment_history ADD CONSTRAINT appointment_history_event_check
      CHECK (event_type IN ('CREATED','RESCHEDULED','CANCELLED','NO_SHOW','CHECKED_IN','WAITING','VISIT_STARTED','VISIT_COMPLETED','CHECKOUT_COMPLETED'));
    ALTER TABLE appointments DROP CONSTRAINT appointments_left_before_seen_check;
    ALTER TABLE appointments DROP CONSTRAINT appointments_outcome_check;
    ALTER TABLE appointments ADD CONSTRAINT appointments_outcome_check CHECK (outcome IS NULL OR outcome IN ('CANCELLED','NO_SHOW'));
    ALTER TABLE appointments
      DROP CONSTRAINT appointments_waiting_duration_check,
      DROP CONSTRAINT appointments_left_note_check,
      DROP CONSTRAINT appointments_left_reason_check,
      DROP CONSTRAINT appointments_quote_snapshot_check,
      DROP CONSTRAINT appointments_left_actor_fk,
      DROP CONSTRAINT appointments_quote_actor_fk,
      DROP CONSTRAINT appointments_quote_service_fk,
      DROP COLUMN waiting_duration_minutes,
      DROP COLUMN left_note,
      DROP COLUMN left_reason,
      DROP COLUMN left_by,
      DROP COLUMN left_at,
      DROP COLUMN quote_source,
      DROP COLUMN quoted_by,
      DROP COLUMN quoted_at,
      DROP COLUMN quoted_amount,
      DROP COLUMN quoted_service_name,
      DROP COLUMN quoted_service_id;
  `);
  const ids = (await knex("permissions").select("id").whereIn("code", permissions)).map((row) => row.id);
  if (ids.length) await knex("role_permissions").whereIn("permission_id", ids).delete();
  await knex("permissions").whereIn("code", permissions).delete();
};
