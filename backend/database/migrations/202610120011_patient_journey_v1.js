const permissions = [
  "appointments.mark_waiting", "appointments.mark_no_show",
  "visits.view", "visits.start", "visits.edit", "visits.complete",
  "checkout.complete",
  "payments.view", "payments.create", "payments.reverse",
  "expenses.view", "expenses.create", "expenses.reverse",
  "cash_movements.view", "cash_movements.create", "cash_movements.reverse",
  "cash_day.view", "cash_day.close",
];

const mappings = {
  OWNER: permissions,
  RECEPTION: ["appointments.mark_waiting", "appointments.mark_no_show", "visits.view", "checkout.complete", "payments.view", "payments.create", "expenses.view", "expenses.create", "cash_movements.view", "cash_movements.create", "cash_day.view", "cash_day.close"],
  CALL_CENTER: ["appointments.mark_no_show"],
  DOCTOR: ["visits.view", "visits.start", "visits.edit", "visits.complete"],
};

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    CREATE EXTENSION IF NOT EXISTS btree_gist;

    CREATE TABLE appointments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), clinic_id uuid NOT NULL, branch_id uuid NOT NULL,
      patient_id uuid NOT NULL, doctor_id uuid NOT NULL, planned_start_at timestamptz NOT NULL,
      planned_end_at timestamptz NOT NULL, planned_duration_minutes smallint NOT NULL,
      source varchar(20) NOT NULL, purpose varchar(40) NOT NULL, journey_state varchar(30) NOT NULL DEFAULT 'NOT_STARTED',
      outcome varchar(20), version integer NOT NULL DEFAULT 1, idempotency_key varchar(120) NOT NULL,
      created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      cancelled_by uuid, cancelled_at timestamptz, cancellation_reason text,
      no_show_by uuid, no_show_at timestamptz, checkout_idempotency_key varchar(120),
      CONSTRAINT appointments_clinic_fk FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE RESTRICT,
      CONSTRAINT appointments_branch_fk FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT appointments_patient_fk FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT appointments_doctor_fk FOREIGN KEY (clinic_id, doctor_id) REFERENCES doctor_profiles(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT appointments_created_by_fk FOREIGN KEY (clinic_id, created_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT appointments_cancelled_by_fk FOREIGN KEY (clinic_id, cancelled_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT appointments_no_show_by_fk FOREIGN KEY (clinic_id, no_show_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT appointments_clinic_id_unique UNIQUE (clinic_id, id),
      CONSTRAINT appointments_idempotency_unique UNIQUE (clinic_id, idempotency_key),
      CONSTRAINT appointments_checkout_idempotency_unique UNIQUE (clinic_id, checkout_idempotency_key),
      CONSTRAINT appointments_duration_check CHECK (planned_duration_minutes BETWEEN 1 AND 720),
      CONSTRAINT appointments_time_check CHECK (planned_end_at = planned_start_at + planned_duration_minutes * interval '1 minute'),
      CONSTRAINT appointments_source_check CHECK (source IN ('CALL_CENTER','RECEPTION','WALK_IN')),
      CONSTRAINT appointments_purpose_check CHECK (purpose IN ('CONSULTATION','FOLLOW_UP','TREATMENT_SESSION','ORTHODONTIC_FOLLOW_UP','EMERGENCY','OTHER')),
      CONSTRAINT appointments_journey_check CHECK (journey_state IN ('NOT_STARTED','ARRIVED','WAITING','WITH_DOCTOR','READY_FOR_CHECKOUT','COMPLETED')),
      CONSTRAINT appointments_outcome_check CHECK (outcome IS NULL OR outcome IN ('CANCELLED','NO_SHOW')),
      CONSTRAINT appointments_version_check CHECK (version > 0),
      CONSTRAINT appointments_cancel_check CHECK ((outcome = 'CANCELLED' AND cancelled_by IS NOT NULL AND cancelled_at IS NOT NULL AND cancellation_reason IS NOT NULL) OR outcome <> 'CANCELLED' OR outcome IS NULL),
      CONSTRAINT appointments_no_show_check CHECK ((outcome = 'NO_SHOW' AND no_show_by IS NOT NULL AND no_show_at IS NOT NULL) OR outcome <> 'NO_SHOW' OR outcome IS NULL),
      CONSTRAINT appointments_doctor_time_exclusion EXCLUDE USING gist
        (doctor_id WITH =, tstzrange(planned_start_at, planned_end_at, '[)') WITH &&)
        WHERE (outcome IS NULL)
    );
    CREATE INDEX appointments_clinic_start_idx ON appointments (clinic_id, planned_start_at);
    CREATE INDEX appointments_patient_start_idx ON appointments (clinic_id, patient_id, planned_start_at DESC);
    CREATE INDEX appointments_doctor_start_idx ON appointments (clinic_id, doctor_id, planned_start_at);
    CREATE TRIGGER appointments_set_updated_at BEFORE UPDATE ON appointments FOR EACH ROW EXECUTE FUNCTION set_updated_at();

    CREATE TABLE appointment_history (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), clinic_id uuid NOT NULL, appointment_id uuid NOT NULL,
      event_type varchar(40) NOT NULL, from_state varchar(30), to_state varchar(30),
      old_doctor_id uuid, new_doctor_id uuid, old_start_at timestamptz, new_start_at timestamptz,
      reason text, actor_user_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT appointment_history_appointment_fk FOREIGN KEY (clinic_id, appointment_id) REFERENCES appointments(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT appointment_history_actor_fk FOREIGN KEY (clinic_id, actor_user_id) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT appointment_history_event_check CHECK (event_type IN ('CREATED','RESCHEDULED','CANCELLED','NO_SHOW','CHECKED_IN','WAITING','VISIT_STARTED','VISIT_COMPLETED','CHECKOUT_COMPLETED'))
    );
    CREATE INDEX appointment_history_lookup_idx ON appointment_history (clinic_id, appointment_id, created_at);

    CREATE TABLE visits (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), clinic_id uuid NOT NULL, branch_id uuid NOT NULL,
      patient_id uuid NOT NULL, appointment_id uuid NOT NULL, doctor_id uuid NOT NULL,
      reason text, diagnosis text, doctor_notes text, administrative_handoff_note text,
      needs_follow_up boolean NOT NULL DEFAULT false, recommended_date date,
      suggested_duration_minutes smallint, preferred_doctor_id uuid,
      status varchar(20) NOT NULL DEFAULT 'DRAFT', version integer NOT NULL DEFAULT 1,
      started_at timestamptz NOT NULL, ended_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT visits_clinic_fk FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE RESTRICT,
      CONSTRAINT visits_branch_fk FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT visits_patient_fk FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT visits_appointment_fk FOREIGN KEY (clinic_id, appointment_id) REFERENCES appointments(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT visits_doctor_fk FOREIGN KEY (clinic_id, doctor_id) REFERENCES doctor_profiles(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT visits_preferred_doctor_fk FOREIGN KEY (clinic_id, preferred_doctor_id) REFERENCES doctor_profiles(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT visits_clinic_id_unique UNIQUE (clinic_id, id),
      CONSTRAINT visits_appointment_unique UNIQUE (appointment_id),
      CONSTRAINT visits_status_check CHECK (status IN ('DRAFT','COMPLETED')),
      CONSTRAINT visits_version_check CHECK (version > 0),
      CONSTRAINT visits_followup_duration_check CHECK (suggested_duration_minutes IS NULL OR suggested_duration_minutes BETWEEN 1 AND 720),
      CONSTRAINT visits_completion_check CHECK ((status = 'DRAFT' AND ended_at IS NULL) OR (status = 'COMPLETED' AND ended_at IS NOT NULL))
    );
    CREATE INDEX visits_patient_idx ON visits (clinic_id, patient_id, started_at DESC);
    CREATE INDEX visits_doctor_idx ON visits (clinic_id, doctor_id, started_at DESC);
    CREATE TRIGGER visits_set_updated_at BEFORE UPDATE ON visits FOR EACH ROW EXECUTE FUNCTION set_updated_at();

    CREATE TABLE visit_service_lines (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), clinic_id uuid NOT NULL, visit_id uuid NOT NULL, service_id uuid NOT NULL,
      service_name_snapshot varchar(160) NOT NULL, reference_price numeric(12,2) NOT NULL,
      actual_charge numeric(12,2) NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT visit_service_lines_visit_fk FOREIGN KEY (clinic_id, visit_id) REFERENCES visits(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT visit_service_lines_service_fk FOREIGN KEY (clinic_id, service_id) REFERENCES services(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT visit_service_lines_exact_unique UNIQUE (visit_id, service_id),
      CONSTRAINT visit_service_lines_reference_check CHECK (reference_price >= 0),
      CONSTRAINT visit_service_lines_charge_check CHECK (actual_charge >= 0)
    );
    CREATE INDEX visit_service_lines_visit_idx ON visit_service_lines (visit_id);
    CREATE TRIGGER visit_service_lines_set_updated_at BEFORE UPDATE ON visit_service_lines FOR EACH ROW EXECUTE FUNCTION set_updated_at();

    CREATE TABLE charges (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), clinic_id uuid NOT NULL, patient_id uuid NOT NULL,
      visit_id uuid NOT NULL, service_line_id uuid NOT NULL, amount numeric(12,2) NOT NULL,
      status varchar(20) NOT NULL DEFAULT 'ACTIVE', created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT charges_patient_fk FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT charges_visit_fk FOREIGN KEY (clinic_id, visit_id) REFERENCES visits(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT charges_service_line_fk FOREIGN KEY (service_line_id) REFERENCES visit_service_lines(id) ON DELETE RESTRICT,
      CONSTRAINT charges_source_unique UNIQUE (service_line_id),
      CONSTRAINT charges_status_check CHECK (status IN ('ACTIVE','REVERSED')),
      CONSTRAINT charges_amount_check CHECK (amount >= 0)
    );
    CREATE INDEX charges_patient_idx ON charges (clinic_id, patient_id, created_at DESC);

    CREATE TABLE payments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), clinic_id uuid NOT NULL, branch_id uuid NOT NULL,
      patient_id uuid NOT NULL, visit_id uuid, amount numeric(12,2) NOT NULL, method varchar(30) NOT NULL,
      status varchar(20) NOT NULL DEFAULT 'POSTED', idempotency_key varchar(120) NOT NULL,
      created_by uuid NOT NULL, occurred_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT payments_branch_fk FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT payments_patient_fk FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT payments_visit_fk FOREIGN KEY (clinic_id, visit_id) REFERENCES visits(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT payments_actor_fk FOREIGN KEY (clinic_id, created_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT payments_clinic_id_unique UNIQUE (clinic_id, id),
      CONSTRAINT payments_idempotency_unique UNIQUE (clinic_id, idempotency_key),
      CONSTRAINT payments_amount_check CHECK (amount > 0),
      CONSTRAINT payments_method_check CHECK (method IN ('CASH','CARD','INSTAPAY','BANK_TRANSFER')),
      CONSTRAINT payments_status_check CHECK (status IN ('POSTED','REVERSED'))
    );
    CREATE INDEX payments_patient_idx ON payments (clinic_id, patient_id, occurred_at DESC);
    CREATE INDEX payments_branch_day_idx ON payments (clinic_id, branch_id, occurred_at);

    CREATE TABLE payment_reversals (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), clinic_id uuid NOT NULL, payment_id uuid NOT NULL,
      reason text NOT NULL, reversed_by uuid NOT NULL, reversed_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT payment_reversals_payment_fk FOREIGN KEY (clinic_id, payment_id) REFERENCES payments(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT payment_reversals_actor_fk FOREIGN KEY (clinic_id, reversed_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT payment_reversals_payment_unique UNIQUE (payment_id)
    );

    CREATE TABLE expenses (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), clinic_id uuid NOT NULL, branch_id uuid NOT NULL,
      amount numeric(12,2) NOT NULL, method varchar(30) NOT NULL, description varchar(240) NOT NULL, note text,
      status varchar(20) NOT NULL DEFAULT 'POSTED', idempotency_key varchar(120) NOT NULL,
      created_by uuid NOT NULL, occurred_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT expenses_branch_fk FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT expenses_actor_fk FOREIGN KEY (clinic_id, created_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT expenses_clinic_id_unique UNIQUE (clinic_id, id),
      CONSTRAINT expenses_idempotency_unique UNIQUE (clinic_id, idempotency_key),
      CONSTRAINT expenses_amount_check CHECK (amount > 0),
      CONSTRAINT expenses_method_check CHECK (method IN ('CASH','CARD','INSTAPAY','BANK_TRANSFER')),
      CONSTRAINT expenses_status_check CHECK (status IN ('POSTED','REVERSED'))
    );
    CREATE INDEX expenses_branch_day_idx ON expenses (clinic_id, branch_id, occurred_at);

    CREATE TABLE expense_reversals (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), clinic_id uuid NOT NULL, expense_id uuid NOT NULL,
      reason text NOT NULL, reversed_by uuid NOT NULL, reversed_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT expense_reversals_expense_fk FOREIGN KEY (clinic_id, expense_id) REFERENCES expenses(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT expense_reversals_actor_fk FOREIGN KEY (clinic_id, reversed_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT expense_reversals_expense_unique UNIQUE (expense_id)
    );

    CREATE TABLE cash_movements (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), clinic_id uuid NOT NULL, branch_id uuid NOT NULL,
      direction varchar(10) NOT NULL, amount numeric(12,2) NOT NULL, reason text NOT NULL,
      status varchar(20) NOT NULL DEFAULT 'POSTED', idempotency_key varchar(120) NOT NULL,
      created_by uuid NOT NULL, occurred_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT cash_movements_branch_fk FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT cash_movements_actor_fk FOREIGN KEY (clinic_id, created_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT cash_movements_clinic_id_unique UNIQUE (clinic_id, id),
      CONSTRAINT cash_movements_idempotency_unique UNIQUE (clinic_id, idempotency_key),
      CONSTRAINT cash_movements_direction_check CHECK (direction IN ('IN','OUT')),
      CONSTRAINT cash_movements_amount_check CHECK (amount > 0),
      CONSTRAINT cash_movements_status_check CHECK (status IN ('POSTED','REVERSED'))
    );
    CREATE INDEX cash_movements_branch_day_idx ON cash_movements (clinic_id, branch_id, occurred_at);

    CREATE TABLE cash_movement_reversals (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), clinic_id uuid NOT NULL, cash_movement_id uuid NOT NULL,
      reason text NOT NULL, reversed_by uuid NOT NULL, reversed_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT cash_movement_reversals_movement_fk FOREIGN KEY (clinic_id, cash_movement_id) REFERENCES cash_movements(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT cash_movement_reversals_actor_fk FOREIGN KEY (clinic_id, reversed_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT cash_movement_reversals_movement_unique UNIQUE (cash_movement_id)
    );

    CREATE TABLE cash_days (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), clinic_id uuid NOT NULL, branch_id uuid NOT NULL,
      business_date date NOT NULL, opening_cash numeric(12,2) NOT NULL DEFAULT 0,
      expected_closing_cash numeric(12,2), actual_counted_cash numeric(12,2), variance numeric(12,2),
      status varchar(20) NOT NULL DEFAULT 'OPEN', version integer NOT NULL DEFAULT 1,
      closed_by uuid, closed_at timestamptz, note text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT cash_days_branch_fk FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT cash_days_closed_by_fk FOREIGN KEY (clinic_id, closed_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT cash_days_unique UNIQUE (clinic_id, branch_id, business_date),
      CONSTRAINT cash_days_status_check CHECK (status IN ('OPEN','CLOSED')),
      CONSTRAINT cash_days_version_check CHECK (version > 0),
      CONSTRAINT cash_days_close_check CHECK ((status = 'OPEN' AND closed_by IS NULL AND closed_at IS NULL) OR (status = 'CLOSED' AND closed_by IS NOT NULL AND closed_at IS NOT NULL))
    );
    CREATE TRIGGER cash_days_set_updated_at BEFORE UPDATE ON cash_days FOR EACH ROW EXECUTE FUNCTION set_updated_at();
  `);

  for (const code of permissions) await knex("permissions").insert({ id: knex.raw("gen_random_uuid()"), code, description: code, is_active: true }).onConflict("code").merge({ description: code, is_active: true });
  const [roles, permissionRows] = await Promise.all([
    knex("roles").select("id", "clinic_id", "code").whereIn("code", Object.keys(mappings)),
    knex("permissions").select("id", "code").whereIn("code", permissions),
  ]);
  const ids = Object.fromEntries(permissionRows.map((row) => [row.code, row.id]));
  const assignments = roles.flatMap((role) => mappings[role.code].map((code) => ({ clinic_id: role.clinic_id, role_id: role.id, permission_id: ids[code] })));
  if (assignments.length) await knex("role_permissions").insert(assignments).onConflict(["role_id", "permission_id"]).ignore();
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  const ids = (await knex("permissions").select("id").whereIn("code", permissions)).map((row) => row.id);
  if (ids.length) { await knex("role_permissions").whereIn("permission_id", ids).delete(); await knex("permissions").whereIn("id", ids).delete(); }
  for (const table of ["cash_days", "cash_movement_reversals", "cash_movements", "expense_reversals", "expenses", "payment_reversals", "payments", "charges", "visit_service_lines", "visits", "appointment_history", "appointments"]) await knex.schema.dropTable(table);
};
