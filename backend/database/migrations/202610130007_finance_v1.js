const permissions = [
  "patient_accounts.view",
  "financial_adjustments.create",
  "refunds.create",
  "refunds.view",
];

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    ALTER TABLE charges ADD CONSTRAINT charges_clinic_id_unique UNIQUE (clinic_id, id);
    ALTER TABLE charges ADD CONSTRAINT charges_finance_identity_unique UNIQUE (clinic_id, patient_id, id);
    ALTER TABLE charges ADD COLUMN doctor_id uuid;
    ALTER TABLE charges ADD COLUMN service_id uuid;
    ALTER TABLE charges ADD COLUMN service_name_snapshot varchar(160);
    ALTER TABLE charges ADD COLUMN tooth_numbers smallint[] NOT NULL DEFAULT '{}';
    ALTER TABLE charges ADD COLUMN surfaces text[] NOT NULL DEFAULT '{}';
    ALTER TABLE charges ADD COLUMN source varchar(30) NOT NULL DEFAULT 'PERFORMED_SERVICE';
    ALTER TABLE charges ADD COLUMN finalized_at timestamptz;
    UPDATE charges charge
    SET doctor_id = visit.doctor_id,
        service_id = line.service_id,
        service_name_snapshot = line.service_name_snapshot,
        tooth_numbers = COALESCE(line.tooth_numbers, '{}'),
        surfaces = COALESCE(line.surfaces, '{}'),
        finalized_at = COALESCE(visit.ended_at, charge.created_at)
    FROM visits visit, visit_service_lines line
    WHERE visit.id = charge.visit_id AND line.id = charge.service_line_id;
    ALTER TABLE charges ALTER COLUMN doctor_id SET NOT NULL;
    ALTER TABLE charges ALTER COLUMN service_id SET NOT NULL;
    ALTER TABLE charges ALTER COLUMN service_name_snapshot SET NOT NULL;
    ALTER TABLE charges ALTER COLUMN finalized_at SET NOT NULL;
    ALTER TABLE charges ADD CONSTRAINT charges_doctor_fk FOREIGN KEY (clinic_id, doctor_id) REFERENCES doctor_profiles(clinic_id, id) ON DELETE RESTRICT;
    ALTER TABLE charges ADD CONSTRAINT charges_service_fk FOREIGN KEY (clinic_id, service_id) REFERENCES services(clinic_id, id) ON DELETE RESTRICT;
    ALTER TABLE charges ADD CONSTRAINT charges_source_check CHECK (source IN ('PERFORMED_SERVICE','APPROVED_ADJUSTMENT'));

    ALTER TABLE payments ADD COLUMN reference_number varchar(40);
    UPDATE payments SET reference_number = 'PAY-' || upper(substr(replace(id::text, '-', ''), 1, 12));
    ALTER TABLE payments ALTER COLUMN reference_number SET NOT NULL;
    ALTER TABLE payments ADD CONSTRAINT payments_reference_unique UNIQUE (clinic_id, reference_number);
    ALTER TABLE payments ADD CONSTRAINT payments_finance_identity_unique UNIQUE (clinic_id, patient_id, id);
    ALTER TABLE payment_reversals ADD COLUMN reference_number varchar(40);
    ALTER TABLE payment_reversals ADD COLUMN idempotency_key varchar(120);
    UPDATE payment_reversals SET reference_number = 'REV-' || upper(substr(replace(id::text, '-', ''), 1, 12)), idempotency_key = 'legacy:' || id::text;
    ALTER TABLE payment_reversals ALTER COLUMN reference_number SET NOT NULL;
    ALTER TABLE payment_reversals ALTER COLUMN idempotency_key SET NOT NULL;
    ALTER TABLE payment_reversals ADD CONSTRAINT payment_reversals_reference_unique UNIQUE (clinic_id, reference_number);
    ALTER TABLE payment_reversals ADD CONSTRAINT payment_reversals_idempotency_unique UNIQUE (clinic_id, idempotency_key);

    CREATE TABLE payment_allocations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      payment_id uuid NOT NULL,
      charge_id uuid NOT NULL,
      amount numeric(12,2) NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT payment_allocations_payment_fk FOREIGN KEY (clinic_id, patient_id, payment_id) REFERENCES payments(clinic_id, patient_id, id) ON DELETE RESTRICT,
      CONSTRAINT payment_allocations_charge_fk FOREIGN KEY (clinic_id, patient_id, charge_id) REFERENCES charges(clinic_id, patient_id, id) ON DELETE RESTRICT,
      CONSTRAINT payment_allocations_finance_identity_unique UNIQUE (clinic_id, patient_id, payment_id, id),
      CONSTRAINT payment_allocations_pair_unique UNIQUE (payment_id, charge_id),
      CONSTRAINT payment_allocations_amount_check CHECK (amount > 0)
    );
    CREATE INDEX payment_allocations_charge_idx ON payment_allocations (clinic_id, charge_id);
    CREATE INDEX payment_allocations_payment_idx ON payment_allocations (clinic_id, payment_id);
    CREATE INDEX charges_patient_outstanding_idx ON charges (clinic_id, patient_id, status, finalized_at, id);
    CREATE INDEX charges_service_report_idx ON charges (clinic_id, service_id, finalized_at) WHERE status = 'ACTIVE';
    CREATE INDEX charges_doctor_report_idx ON charges (clinic_id, doctor_id, finalized_at) WHERE status = 'ACTIVE';

    CREATE TABLE financial_adjustments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      charge_id uuid NOT NULL,
      adjustment_type varchar(30) NOT NULL,
      before_effective_amount numeric(12,2) NOT NULL,
      delta_amount numeric(12,2) NOT NULL,
      after_effective_amount numeric(12,2) NOT NULL,
      reason text NOT NULL,
      idempotency_key varchar(120) NOT NULL,
      created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT financial_adjustments_patient_fk FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT financial_adjustments_charge_fk FOREIGN KEY (clinic_id, patient_id, charge_id) REFERENCES charges(clinic_id, patient_id, id) ON DELETE RESTRICT,
      CONSTRAINT financial_adjustments_actor_fk FOREIGN KEY (clinic_id, created_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT financial_adjustments_clinic_id_unique UNIQUE (clinic_id, id),
      CONSTRAINT financial_adjustments_idempotency_unique UNIQUE (clinic_id, idempotency_key),
      CONSTRAINT financial_adjustments_type_check CHECK (adjustment_type IN ('DISCOUNT','WRITE_OFF','CHARGE_CORRECTION')),
      CONSTRAINT financial_adjustments_delta_check CHECK (delta_amount <> 0),
      CONSTRAINT financial_adjustments_reduction_check CHECK (adjustment_type = 'CHARGE_CORRECTION' OR delta_amount < 0),
      CONSTRAINT financial_adjustments_equation_check CHECK (after_effective_amount = before_effective_amount + delta_amount),
      CONSTRAINT financial_adjustments_non_negative_check CHECK (after_effective_amount >= 0)
    );
    CREATE INDEX financial_adjustments_patient_idx ON financial_adjustments (clinic_id, patient_id, created_at DESC);
    CREATE INDEX financial_adjustments_charge_idx ON financial_adjustments (clinic_id, charge_id, created_at);

    CREATE TABLE refunds (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      branch_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      payment_id uuid NOT NULL,
      amount numeric(12,2) NOT NULL,
      method varchar(30) NOT NULL,
      reason text NOT NULL,
      reference_number varchar(40) NOT NULL,
      idempotency_key varchar(120) NOT NULL,
      status varchar(20) NOT NULL DEFAULT 'POSTED',
      created_by uuid NOT NULL,
      occurred_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT refunds_branch_fk FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT refunds_patient_fk FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT refunds_payment_fk FOREIGN KEY (clinic_id, patient_id, payment_id) REFERENCES payments(clinic_id, patient_id, id) ON DELETE RESTRICT,
      CONSTRAINT refunds_actor_fk FOREIGN KEY (clinic_id, created_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT refunds_clinic_id_unique UNIQUE (clinic_id, id),
      CONSTRAINT refunds_finance_identity_unique UNIQUE (clinic_id, patient_id, payment_id, id),
      CONSTRAINT refunds_reference_unique UNIQUE (clinic_id, reference_number),
      CONSTRAINT refunds_idempotency_unique UNIQUE (clinic_id, idempotency_key),
      CONSTRAINT refunds_amount_check CHECK (amount > 0),
      CONSTRAINT refunds_method_check CHECK (method IN ('CASH','CARD','INSTAPAY','BANK_TRANSFER')),
      CONSTRAINT refunds_status_check CHECK (status IN ('POSTED','REVERSED'))
    );
    CREATE INDEX refunds_payment_idx ON refunds (clinic_id, payment_id, occurred_at);
    CREATE INDEX refunds_branch_day_idx ON refunds (clinic_id, branch_id, occurred_at);

    CREATE TABLE refund_allocations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      payment_id uuid NOT NULL,
      refund_id uuid NOT NULL,
      payment_allocation_id uuid NOT NULL,
      amount numeric(12,2) NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT refund_allocations_refund_fk FOREIGN KEY (clinic_id, patient_id, payment_id, refund_id) REFERENCES refunds(clinic_id, patient_id, payment_id, id) ON DELETE RESTRICT,
      CONSTRAINT refund_allocations_payment_allocation_fk FOREIGN KEY (clinic_id, patient_id, payment_id, payment_allocation_id) REFERENCES payment_allocations(clinic_id, patient_id, payment_id, id) ON DELETE RESTRICT,
      CONSTRAINT refund_allocations_pair_unique UNIQUE (refund_id, payment_allocation_id),
      CONSTRAINT refund_allocations_amount_check CHECK (amount > 0)
    );
    CREATE INDEX refund_allocations_payment_idx ON refund_allocations (clinic_id, payment_allocation_id);

    CREATE VIEW charge_financial_balances AS
    SELECT charge.id, charge.clinic_id, charge.patient_id, charge.visit_id, charge.doctor_id,
      charge.service_id, charge.service_name_snapshot, charge.tooth_numbers, charge.surfaces,
      charge.amount AS original_amount, charge.finalized_at, charge.status,
      charge.amount + COALESCE(adjustment.delta, 0) AS effective_amount,
      COALESCE(allocation.allocated, 0) AS allocated_amount,
      COALESCE(refund.refunded, 0) AS refunded_amount,
      COALESCE(allocation.allocated, 0) - COALESCE(refund.refunded, 0) AS net_paid,
      charge.amount + COALESCE(adjustment.delta, 0) - COALESCE(allocation.allocated, 0) + COALESCE(refund.refunded, 0) AS outstanding_amount
    FROM charges charge
    LEFT JOIN LATERAL (
      SELECT SUM(delta_amount) AS delta FROM financial_adjustments value
      WHERE value.clinic_id = charge.clinic_id AND value.charge_id = charge.id
    ) adjustment ON true
    LEFT JOIN LATERAL (
      SELECT SUM(value.amount) AS allocated FROM payment_allocations value
      JOIN payments payment ON payment.clinic_id = value.clinic_id AND payment.id = value.payment_id
      WHERE value.clinic_id = charge.clinic_id AND value.charge_id = charge.id AND payment.status = 'POSTED'
    ) allocation ON true
    LEFT JOIN LATERAL (
      SELECT SUM(value.amount) AS refunded FROM refund_allocations value
      JOIN payment_allocations source ON source.id = value.payment_allocation_id AND source.clinic_id = value.clinic_id
      JOIN refunds refund_row ON refund_row.id = value.refund_id AND refund_row.clinic_id = value.clinic_id
      WHERE source.charge_id = charge.id AND refund_row.status = 'POSTED'
    ) refund ON true;

    CREATE VIEW patient_financial_balances AS
    SELECT clinic_id, patient_id,
      COALESCE(SUM(effective_amount), 0)::numeric(12,2) AS effective_charges,
      COALESCE(SUM(net_paid), 0)::numeric(12,2) AS net_paid,
      COALESCE(SUM(outstanding_amount), 0)::numeric(12,2) AS outstanding_amount
    FROM charge_financial_balances
    WHERE status = 'ACTIVE'
    GROUP BY clinic_id, patient_id;

    CREATE FUNCTION finance_lock_patient_scope() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE payload jsonb; clinic_key uuid; patient_key uuid;
    BEGIN
      payload := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
      clinic_key := (payload ->> 'clinic_id')::uuid;
      patient_key := (payload ->> 'patient_id')::uuid;
      PERFORM pg_advisory_xact_lock(hashtextextended('finance-patient:' || clinic_key::text || ':' || patient_key::text, 0));
      RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
    END $$;
    CREATE TRIGGER payments_patient_lock BEFORE INSERT OR UPDATE OR DELETE ON payments FOR EACH ROW EXECUTE FUNCTION finance_lock_patient_scope();
    CREATE TRIGGER payment_allocations_patient_lock BEFORE INSERT OR UPDATE OR DELETE ON payment_allocations FOR EACH ROW EXECUTE FUNCTION finance_lock_patient_scope();
    CREATE TRIGGER financial_adjustments_patient_lock BEFORE INSERT OR UPDATE OR DELETE ON financial_adjustments FOR EACH ROW EXECUTE FUNCTION finance_lock_patient_scope();
    CREATE TRIGGER refunds_patient_lock BEFORE INSERT OR UPDATE OR DELETE ON refunds FOR EACH ROW EXECUTE FUNCTION finance_lock_patient_scope();
    CREATE TRIGGER refund_allocations_patient_lock BEFORE INSERT OR UPDATE OR DELETE ON refund_allocations FOR EACH ROW EXECUTE FUNCTION finance_lock_patient_scope();

    CREATE FUNCTION finance_prevent_allocation_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'financial allocations are immutable' USING ERRCODE = '23514'; END $$;
    CREATE TRIGGER payment_allocations_immutable BEFORE UPDATE OR DELETE ON payment_allocations FOR EACH ROW EXECUTE FUNCTION finance_prevent_allocation_mutation();
    CREATE TRIGGER refund_allocations_immutable BEFORE UPDATE OR DELETE ON refund_allocations FOR EACH ROW EXECUTE FUNCTION finance_prevent_allocation_mutation();

    CREATE FUNCTION finance_assert_payment_fully_allocated() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE payment_row payments%ROWTYPE; allocated numeric(12,2);
    BEGIN
      SELECT * INTO payment_row FROM payments WHERE id = COALESCE(NEW.payment_id, OLD.payment_id);
      IF FOUND AND payment_row.status = 'POSTED' THEN
        SELECT COALESCE(SUM(amount), 0) INTO allocated FROM payment_allocations WHERE payment_id = payment_row.id;
        IF allocated <> payment_row.amount THEN RAISE EXCEPTION 'posted payment must be fully allocated' USING ERRCODE = '23514'; END IF;
      END IF;
      RETURN NULL;
    END $$;
    CREATE CONSTRAINT TRIGGER payment_allocations_total_guard AFTER INSERT OR UPDATE OR DELETE ON payment_allocations DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance_assert_payment_fully_allocated();
    CREATE FUNCTION finance_assert_payment_row_fully_allocated() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE allocated numeric(12,2);
    BEGIN
      IF NEW.status = 'POSTED' THEN
        SELECT COALESCE(SUM(amount), 0) INTO allocated FROM payment_allocations WHERE payment_id = NEW.id;
        IF allocated <> NEW.amount THEN RAISE EXCEPTION 'posted payment must be fully allocated' USING ERRCODE = '23514'; END IF;
      END IF;
      RETURN NULL;
    END $$;
    CREATE CONSTRAINT TRIGGER payments_total_guard AFTER INSERT OR UPDATE OF amount, status ON payments DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance_assert_payment_row_fully_allocated();

    CREATE FUNCTION finance_assert_charge_balance() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE charge_key uuid; allocation_key uuid; payload jsonb; balance record;
    BEGIN
      payload := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
      IF TG_TABLE_NAME IN ('financial_adjustments', 'payment_allocations') THEN
        charge_key := (payload ->> 'charge_id')::uuid;
      ELSE
        allocation_key := (payload ->> 'payment_allocation_id')::uuid;
        SELECT charge_id INTO charge_key FROM payment_allocations WHERE id = allocation_key;
      END IF;
      SELECT effective_amount, net_paid INTO balance FROM charge_financial_balances WHERE id = charge_key;
      IF FOUND AND (balance.effective_amount < 0 OR balance.net_paid > balance.effective_amount) THEN RAISE EXCEPTION 'charge balance invariant violated' USING ERRCODE = '23514'; END IF;
      IF FOUND AND TG_TABLE_NAME = 'financial_adjustments' AND TG_OP <> 'DELETE' AND balance.effective_amount <> (payload ->> 'after_effective_amount')::numeric THEN RAISE EXCEPTION 'adjustment chain invariant violated' USING ERRCODE = '23514'; END IF;
      RETURN NULL;
    END $$;
    CREATE CONSTRAINT TRIGGER adjustment_charge_balance_guard AFTER INSERT OR UPDATE OR DELETE ON financial_adjustments DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance_assert_charge_balance();
    CREATE CONSTRAINT TRIGGER allocation_charge_balance_guard AFTER INSERT OR UPDATE OR DELETE ON payment_allocations DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance_assert_charge_balance();
    CREATE CONSTRAINT TRIGGER refund_charge_balance_guard AFTER INSERT OR UPDATE OR DELETE ON refund_allocations DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance_assert_charge_balance();

    CREATE FUNCTION finance_assert_payment_charge_balances() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM payment_allocations allocation
        JOIN charge_financial_balances balance ON balance.id = allocation.charge_id AND balance.clinic_id = allocation.clinic_id
        WHERE allocation.payment_id = NEW.id AND (balance.effective_amount < 0 OR balance.net_paid > balance.effective_amount)
      ) THEN RAISE EXCEPTION 'payment status violates charge balance' USING ERRCODE = '23514'; END IF;
      RETURN NULL;
    END $$;
    CREATE CONSTRAINT TRIGGER payment_status_charge_balance_guard AFTER INSERT OR UPDATE OF status ON payments DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance_assert_payment_charge_balances();

    CREATE FUNCTION finance_assert_refund_charge_balances() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM refund_allocations refund_allocation
        JOIN payment_allocations allocation ON allocation.id = refund_allocation.payment_allocation_id AND allocation.clinic_id = refund_allocation.clinic_id
        JOIN charge_financial_balances balance ON balance.id = allocation.charge_id AND balance.clinic_id = allocation.clinic_id
        WHERE refund_allocation.refund_id = NEW.id AND (balance.effective_amount < 0 OR balance.net_paid > balance.effective_amount)
      ) THEN RAISE EXCEPTION 'refund status violates charge balance' USING ERRCODE = '23514'; END IF;
      RETURN NULL;
    END $$;
    CREATE CONSTRAINT TRIGGER refund_status_charge_balance_guard AFTER INSERT OR UPDATE OF status ON refunds DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance_assert_refund_charge_balances();

    CREATE FUNCTION finance_assert_refund_allocations() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE refund_row refunds%ROWTYPE; allocated numeric(12,2); source_amount numeric(12,2); refunded_amount numeric(12,2); source_id uuid;
    BEGIN
      SELECT * INTO refund_row FROM refunds WHERE id = COALESCE(NEW.refund_id, OLD.refund_id);
      IF FOUND AND refund_row.status = 'POSTED' THEN
        SELECT COALESCE(SUM(amount), 0) INTO allocated FROM refund_allocations WHERE refund_id = refund_row.id;
        IF allocated <> refund_row.amount THEN RAISE EXCEPTION 'posted refund must be fully allocated' USING ERRCODE = '23514'; END IF;
      END IF;
      source_id := COALESCE(NEW.payment_allocation_id, OLD.payment_allocation_id);
      SELECT amount INTO source_amount FROM payment_allocations WHERE id = source_id;
      SELECT COALESCE(SUM(value.amount), 0) INTO refunded_amount FROM refund_allocations value JOIN refunds parent ON parent.id = value.refund_id WHERE value.payment_allocation_id = source_id AND parent.status = 'POSTED';
      IF refunded_amount > source_amount THEN RAISE EXCEPTION 'refund exceeds payment allocation' USING ERRCODE = '23514'; END IF;
      RETURN NULL;
    END $$;
    CREATE CONSTRAINT TRIGGER refund_allocations_total_guard AFTER INSERT OR UPDATE OR DELETE ON refund_allocations DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance_assert_refund_allocations();
    CREATE FUNCTION finance_assert_refund_row_allocated() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE allocated numeric(12,2);
    BEGIN
      IF NEW.status = 'POSTED' THEN
        SELECT COALESCE(SUM(amount), 0) INTO allocated FROM refund_allocations WHERE refund_id = NEW.id;
        IF allocated <> NEW.amount THEN RAISE EXCEPTION 'posted refund must be fully allocated' USING ERRCODE = '23514'; END IF;
      END IF;
      RETURN NULL;
    END $$;
    CREATE CONSTRAINT TRIGGER refunds_total_guard AFTER INSERT OR UPDATE OF amount, status ON refunds DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance_assert_refund_row_allocated();

    CREATE FUNCTION finance_prevent_adjustment_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'financial adjustments are immutable' USING ERRCODE = '23514'; END $$;
    CREATE TRIGGER financial_adjustments_immutable BEFORE UPDATE OR DELETE ON financial_adjustments FOR EACH ROW EXECUTE FUNCTION finance_prevent_adjustment_mutation();

    CREATE INDEX financial_adjustments_clinic_created_idx ON financial_adjustments (clinic_id, created_at DESC);
    CREATE INDEX refund_allocations_clinic_created_idx ON refund_allocations (clinic_id, created_at DESC);
    CREATE INDEX payment_reversals_clinic_reversed_idx ON payment_reversals (clinic_id, reversed_at DESC);
    CREATE INDEX expense_reversals_clinic_reversed_idx ON expense_reversals (clinic_id, reversed_at DESC);
    CREATE INDEX cash_movement_reversals_clinic_reversed_idx ON cash_movement_reversals (clinic_id, reversed_at DESC);

    CREATE TABLE patient_credits (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      branch_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      amount numeric(12,2) NOT NULL,
      method varchar(30) NOT NULL,
      reference_number varchar(40) NOT NULL,
      idempotency_key varchar(120) NOT NULL,
      status varchar(20) NOT NULL DEFAULT 'POSTED',
      created_by uuid NOT NULL,
      occurred_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT patient_credits_branch_fk FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_credits_patient_fk FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_credits_actor_fk FOREIGN KEY (clinic_id, created_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_credits_reference_unique UNIQUE (clinic_id, reference_number),
      CONSTRAINT patient_credits_idempotency_unique UNIQUE (clinic_id, idempotency_key),
      CONSTRAINT patient_credits_amount_check CHECK (amount > 0),
      CONSTRAINT patient_credits_method_check CHECK (method IN ('CASH','CARD','INSTAPAY','BANK_TRANSFER')),
      CONSTRAINT patient_credits_status_check CHECK (status IN ('POSTED','APPLIED','REFUNDED'))
    );
    CREATE INDEX patient_credits_patient_idx ON patient_credits (clinic_id, patient_id, occurred_at DESC);

    CREATE TABLE cash_day_events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      branch_id uuid NOT NULL,
      cash_day_id uuid NOT NULL,
      event_type varchar(20) NOT NULL,
      opening_cash numeric(12,2),
      expected_cash numeric(12,2),
      actual_cash numeric(12,2),
      variance numeric(12,2),
      reason text,
      actor_id uuid NOT NULL,
      occurred_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT cash_day_events_day_fk FOREIGN KEY (cash_day_id) REFERENCES cash_days(id) ON DELETE RESTRICT,
      CONSTRAINT cash_day_events_branch_fk FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT cash_day_events_actor_fk FOREIGN KEY (clinic_id, actor_id) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT cash_day_events_type_check CHECK (event_type IN ('OPENED','CLOSED','REOPENED'))
    );
    CREATE INDEX cash_day_events_day_idx ON cash_day_events (cash_day_id, occurred_at);
    INSERT INTO cash_day_events (clinic_id, branch_id, cash_day_id, event_type, opening_cash, actor_id, occurred_at)
      SELECT clinic_id, branch_id, id, 'OPENED', opening_cash, opened_by, opened_at FROM cash_days;
    INSERT INTO cash_day_events (clinic_id, branch_id, cash_day_id, event_type, expected_cash, actual_cash, variance, reason, actor_id, occurred_at)
      SELECT clinic_id, branch_id, id, 'CLOSED', expected_closing_cash, actual_counted_cash, variance, note, closed_by, closed_at
      FROM cash_days WHERE status = 'CLOSED';

    ALTER TABLE employee_compensation_adjustments ADD COLUMN branch_id uuid;
    ALTER TABLE employee_compensation_adjustments ADD COLUMN payment_method varchar(30);
    ALTER TABLE employee_compensation_adjustments ADD COLUMN cash_movement_id uuid;
    ALTER TABLE employee_compensation_adjustments ADD COLUMN idempotency_key varchar(120);
    ALTER TABLE employee_compensation_adjustments ADD CONSTRAINT compensation_adjustments_branch_fk FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT;
    ALTER TABLE employee_compensation_adjustments ADD CONSTRAINT compensation_adjustments_cash_movement_fk FOREIGN KEY (clinic_id, cash_movement_id) REFERENCES cash_movements(clinic_id, id) ON DELETE RESTRICT;
    ALTER TABLE employee_compensation_adjustments ADD CONSTRAINT compensation_adjustments_payment_method_check CHECK (payment_method IS NULL OR payment_method IN ('CASH','CARD','INSTAPAY','BANK_TRANSFER'));
    CREATE UNIQUE INDEX compensation_adjustments_idempotency_unique ON employee_compensation_adjustments (clinic_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
    CREATE UNIQUE INDEX compensation_adjustments_cash_movement_unique ON employee_compensation_adjustments (cash_movement_id) WHERE cash_movement_id IS NOT NULL;
  `);

  for (const code of permissions) {
    await knex("permissions").insert({ id: knex.raw("gen_random_uuid()"), code, description: code, is_active: true }).onConflict("code").merge({ is_active: true });
  }
  const permissionRows = await knex("permissions").select("id", "code").whereIn("code", permissions);
  const permissionIds = Object.fromEntries(permissionRows.map((row) => [row.code, row.id]));
  const roles = await knex("roles").select("id", "clinic_id", "code").whereIn("code", ["OWNER", "RECEPTION"]);
  const assignments = roles.flatMap((role) => {
    const codes = role.code === "OWNER" ? permissions : ["patient_accounts.view"];
    return codes.map((code) => ({ clinic_id: role.clinic_id, role_id: role.id, permission_id: permissionIds[code] }));
  });
  if (assignments.length) await knex("role_permissions").insert(assignments).onConflict(["role_id", "permission_id"]).ignore();
}

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  const ids = (await knex("permissions").select("id").whereIn("code", permissions)).map((row) => row.id);
  if (ids.length) {
    await knex("role_permissions").whereIn("permission_id", ids).delete();
    await knex("permissions").whereIn("id", ids).delete();
  }
  await knex.raw(`
    DROP VIEW IF EXISTS patient_financial_balances;
    DROP VIEW IF EXISTS charge_financial_balances;
    DROP TRIGGER IF EXISTS refund_allocations_immutable ON refund_allocations;
    DROP TRIGGER IF EXISTS payment_allocations_immutable ON payment_allocations;
    DROP TRIGGER IF EXISTS refund_allocations_patient_lock ON refund_allocations;
    DROP TRIGGER IF EXISTS refunds_patient_lock ON refunds;
    DROP TRIGGER IF EXISTS financial_adjustments_patient_lock ON financial_adjustments;
    DROP TRIGGER IF EXISTS payment_allocations_patient_lock ON payment_allocations;
    DROP TRIGGER IF EXISTS payments_patient_lock ON payments;
    DROP TRIGGER IF EXISTS refunds_total_guard ON refunds;
    DROP TRIGGER IF EXISTS refund_status_charge_balance_guard ON refunds;
    DROP TRIGGER IF EXISTS refund_allocations_total_guard ON refund_allocations;
    DROP TRIGGER IF EXISTS refund_charge_balance_guard ON refund_allocations;
    DROP TRIGGER IF EXISTS allocation_charge_balance_guard ON payment_allocations;
    DROP TRIGGER IF EXISTS adjustment_charge_balance_guard ON financial_adjustments;
    DROP TRIGGER IF EXISTS financial_adjustments_immutable ON financial_adjustments;
    DROP TRIGGER IF EXISTS payments_total_guard ON payments;
    DROP TRIGGER IF EXISTS payment_status_charge_balance_guard ON payments;
    DROP TRIGGER IF EXISTS payment_allocations_total_guard ON payment_allocations;
    DROP FUNCTION IF EXISTS finance_assert_refund_row_allocated();
    DROP FUNCTION IF EXISTS finance_assert_refund_charge_balances();
    DROP FUNCTION IF EXISTS finance_assert_refund_allocations();
    DROP FUNCTION IF EXISTS finance_assert_charge_balance();
    DROP FUNCTION IF EXISTS finance_prevent_adjustment_mutation();
    DROP FUNCTION IF EXISTS finance_assert_payment_row_fully_allocated();
    DROP FUNCTION IF EXISTS finance_assert_payment_charge_balances();
    DROP FUNCTION IF EXISTS finance_assert_payment_fully_allocated();
    DROP FUNCTION IF EXISTS finance_prevent_allocation_mutation();
    DROP FUNCTION IF EXISTS finance_lock_patient_scope();
  `);
  await knex.schema.dropTableIfExists("cash_day_events");
  await knex.raw(`
    DROP INDEX IF EXISTS compensation_adjustments_cash_movement_unique;
    DROP INDEX IF EXISTS compensation_adjustments_idempotency_unique;
    ALTER TABLE employee_compensation_adjustments DROP CONSTRAINT IF EXISTS compensation_adjustments_payment_method_check;
    ALTER TABLE employee_compensation_adjustments DROP CONSTRAINT IF EXISTS compensation_adjustments_cash_movement_fk;
    ALTER TABLE employee_compensation_adjustments DROP CONSTRAINT IF EXISTS compensation_adjustments_branch_fk;
    ALTER TABLE employee_compensation_adjustments DROP COLUMN IF EXISTS idempotency_key;
    ALTER TABLE employee_compensation_adjustments DROP COLUMN IF EXISTS cash_movement_id;
    ALTER TABLE employee_compensation_adjustments DROP COLUMN IF EXISTS payment_method;
    ALTER TABLE employee_compensation_adjustments DROP COLUMN IF EXISTS branch_id;
  `);
  await knex.schema.dropTableIfExists("patient_credits");
  await knex.schema.dropTableIfExists("refund_allocations");
  await knex.schema.dropTableIfExists("refunds");
  await knex.schema.dropTableIfExists("financial_adjustments");
  await knex.schema.dropTableIfExists("payment_allocations");
  await knex.raw(`
    ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_reference_unique;
    ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_finance_identity_unique;
    ALTER TABLE payments DROP COLUMN IF EXISTS reference_number;
    ALTER TABLE payment_reversals DROP CONSTRAINT IF EXISTS payment_reversals_idempotency_unique;
    ALTER TABLE payment_reversals DROP CONSTRAINT IF EXISTS payment_reversals_reference_unique;
    ALTER TABLE payment_reversals DROP COLUMN IF EXISTS idempotency_key;
    ALTER TABLE payment_reversals DROP COLUMN IF EXISTS reference_number;
    ALTER TABLE charges DROP CONSTRAINT IF EXISTS charges_source_check;
    ALTER TABLE charges DROP CONSTRAINT IF EXISTS charges_service_fk;
    ALTER TABLE charges DROP CONSTRAINT IF EXISTS charges_doctor_fk;
    ALTER TABLE charges DROP COLUMN IF EXISTS finalized_at;
    ALTER TABLE charges DROP COLUMN IF EXISTS source;
    ALTER TABLE charges DROP COLUMN IF EXISTS surfaces;
    ALTER TABLE charges DROP COLUMN IF EXISTS tooth_numbers;
    ALTER TABLE charges DROP COLUMN IF EXISTS service_name_snapshot;
    ALTER TABLE charges DROP COLUMN IF EXISTS service_id;
    ALTER TABLE charges DROP COLUMN IF EXISTS doctor_id;
    ALTER TABLE charges DROP CONSTRAINT IF EXISTS charges_clinic_id_unique;
    ALTER TABLE charges DROP CONSTRAINT IF EXISTS charges_finance_identity_unique;
  `);
}
