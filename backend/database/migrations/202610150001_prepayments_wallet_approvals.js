const paymentMethods = ["CASH", "CARD", "INSTAPAY", "BANK_TRANSFER", "ELECTRONIC_WALLET"];
const permissions = ["patient_credits.create", "patient_credits.apply", "finance_requests.execute"];

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    ALTER TABLE payments DROP CONSTRAINT payments_method_check;
    ALTER TABLE payments ADD CONSTRAINT payments_method_check CHECK (method IN (${paymentMethods.map((value) => `'${value}'`).join(",")}));
    ALTER TABLE expenses DROP CONSTRAINT expenses_method_check;
    ALTER TABLE expenses ADD CONSTRAINT expenses_method_check CHECK (method IN (${paymentMethods.map((value) => `'${value}'`).join(",")}));
    ALTER TABLE refunds DROP CONSTRAINT refunds_method_check;
    ALTER TABLE refunds ADD CONSTRAINT refunds_method_check CHECK (method IN (${paymentMethods.map((value) => `'${value}'`).join(",")}));
    ALTER TABLE patient_credits DROP CONSTRAINT patient_credits_method_check;
    ALTER TABLE patient_credits ADD CONSTRAINT patient_credits_method_check CHECK (method IN (${paymentMethods.map((value) => `'${value}'`).join(",")}));
    ALTER TABLE supplier_payments DROP CONSTRAINT supplier_payments_method_check;
    ALTER TABLE supplier_payments ADD CONSTRAINT supplier_payments_method_check CHECK (method IN (${paymentMethods.map((value) => `'${value}'`).join(",")}));
    ALTER TABLE employee_compensation_adjustments DROP CONSTRAINT compensation_adjustments_payment_method_check;
    ALTER TABLE employee_compensation_adjustments ADD CONSTRAINT compensation_adjustments_payment_method_check CHECK (payment_method IS NULL OR payment_method IN (${paymentMethods.map((value) => `'${value}'`).join(",")}));
    ALTER TABLE finance_reference_counters DROP CONSTRAINT finance_reference_counters_type_check;
    ALTER TABLE finance_reference_counters ADD CONSTRAINT finance_reference_counters_type_check CHECK (transaction_type IN ('PAY','RFD','REV','ADJ','EXP','CRD','CAP','CRF'));

    ALTER TABLE patient_credits
      ADD COLUMN business_date date,
      ADD COLUMN external_reference varchar(180),
      ADD COLUMN administrative_note text,
      ADD CONSTRAINT patient_credits_finance_identity_unique UNIQUE (clinic_id, patient_id, id);
    UPDATE patient_credits credit
      SET business_date = (credit.occurred_at AT TIME ZONE COALESCE((SELECT timezone FROM clinics WHERE id = credit.clinic_id), 'Africa/Cairo'))::date;
    ALTER TABLE patient_credits ALTER COLUMN business_date SET NOT NULL;

    CREATE TABLE patient_credit_applications (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      branch_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      amount numeric(12,2) NOT NULL,
      reference_number varchar(40) NOT NULL,
      idempotency_key varchar(120) NOT NULL,
      business_date date NOT NULL,
      created_by uuid NOT NULL,
      occurred_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT patient_credit_applications_branch_fk FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_credit_applications_patient_fk FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_credit_applications_actor_fk FOREIGN KEY (clinic_id, created_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_credit_applications_identity_unique UNIQUE (clinic_id, patient_id, id),
      CONSTRAINT patient_credit_applications_reference_unique UNIQUE (clinic_id, reference_number),
      CONSTRAINT patient_credit_applications_idempotency_unique UNIQUE (clinic_id, idempotency_key),
      CONSTRAINT patient_credit_applications_amount_check CHECK (amount > 0)
    );
    CREATE INDEX patient_credit_applications_patient_idx ON patient_credit_applications (clinic_id, patient_id, occurred_at DESC);

    CREATE TABLE patient_credit_application_allocations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      application_id uuid NOT NULL,
      credit_id uuid NOT NULL,
      charge_id uuid NOT NULL,
      amount numeric(12,2) NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT credit_application_allocations_application_fk FOREIGN KEY (clinic_id, patient_id, application_id) REFERENCES patient_credit_applications(clinic_id, patient_id, id) ON DELETE RESTRICT,
      CONSTRAINT credit_application_allocations_credit_fk FOREIGN KEY (clinic_id, patient_id, credit_id) REFERENCES patient_credits(clinic_id, patient_id, id) ON DELETE RESTRICT,
      CONSTRAINT credit_application_allocations_charge_fk FOREIGN KEY (clinic_id, patient_id, charge_id) REFERENCES charges(clinic_id, patient_id, id) ON DELETE RESTRICT,
      CONSTRAINT credit_application_allocations_pair_unique UNIQUE (application_id, credit_id, charge_id),
      CONSTRAINT credit_application_allocations_amount_check CHECK (amount > 0)
    );
    CREATE INDEX credit_application_allocations_credit_idx ON patient_credit_application_allocations (clinic_id, credit_id);
    CREATE INDEX credit_application_allocations_charge_idx ON patient_credit_application_allocations (clinic_id, charge_id);

    CREATE TABLE patient_credit_refunds (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      branch_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      credit_id uuid NOT NULL,
      amount numeric(12,2) NOT NULL,
      method varchar(30) NOT NULL,
      reason text NOT NULL,
      external_reference varchar(180),
      reference_number varchar(40) NOT NULL,
      idempotency_key varchar(120) NOT NULL,
      business_date date NOT NULL,
      created_by uuid NOT NULL,
      occurred_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT patient_credit_refunds_branch_fk FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_credit_refunds_credit_fk FOREIGN KEY (clinic_id, patient_id, credit_id) REFERENCES patient_credits(clinic_id, patient_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_credit_refunds_actor_fk FOREIGN KEY (clinic_id, created_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_credit_refunds_reference_unique UNIQUE (clinic_id, reference_number),
      CONSTRAINT patient_credit_refunds_idempotency_unique UNIQUE (clinic_id, idempotency_key),
      CONSTRAINT patient_credit_refunds_amount_check CHECK (amount > 0),
      CONSTRAINT patient_credit_refunds_method_check CHECK (method IN (${paymentMethods.map((value) => `'${value}'`).join(",")}))
    );
    CREATE INDEX patient_credit_refunds_credit_idx ON patient_credit_refunds (clinic_id, credit_id, occurred_at);

    CREATE VIEW patient_credit_balances AS
    SELECT credit.id, credit.clinic_id, credit.branch_id, credit.patient_id, credit.amount AS funded_amount,
      COALESCE(application.applied_amount, 0)::numeric(12,2) AS applied_amount,
      COALESCE(refund.refunded_amount, 0)::numeric(12,2) AS refunded_amount,
      (credit.amount - COALESCE(application.applied_amount, 0) - COALESCE(refund.refunded_amount, 0))::numeric(12,2) AS available_amount
    FROM patient_credits credit
    LEFT JOIN LATERAL (
      SELECT SUM(value.amount) AS applied_amount FROM patient_credit_application_allocations value
      WHERE value.clinic_id = credit.clinic_id AND value.credit_id = credit.id
    ) application ON true
    LEFT JOIN LATERAL (
      SELECT SUM(value.amount) AS refunded_amount FROM patient_credit_refunds value
      WHERE value.clinic_id = credit.clinic_id AND value.credit_id = credit.id
    ) refund ON true
    WHERE credit.status = 'POSTED';

    CREATE OR REPLACE VIEW charge_financial_balances AS
    SELECT charge.id, charge.clinic_id, charge.patient_id, charge.visit_id, charge.doctor_id,
      charge.service_id, charge.service_name_snapshot, charge.tooth_numbers, charge.surfaces,
      charge.amount AS original_amount, charge.finalized_at, charge.status,
      charge.amount + COALESCE(adjustment.delta, 0) AS effective_amount,
      COALESCE(allocation.allocated, 0) + COALESCE(credit_application.applied, 0) AS allocated_amount,
      COALESCE(refund.refunded, 0) AS refunded_amount,
      COALESCE(allocation.allocated, 0) - COALESCE(refund.refunded, 0) + COALESCE(credit_application.applied, 0) AS net_paid,
      charge.amount + COALESCE(adjustment.delta, 0) - COALESCE(allocation.allocated, 0) + COALESCE(refund.refunded, 0) - COALESCE(credit_application.applied, 0) AS outstanding_amount
    FROM charges charge
    LEFT JOIN LATERAL (SELECT SUM(delta_amount) AS delta FROM financial_adjustments value WHERE value.clinic_id = charge.clinic_id AND value.charge_id = charge.id) adjustment ON true
    LEFT JOIN LATERAL (SELECT SUM(value.amount) AS allocated FROM payment_allocations value JOIN payments payment ON payment.clinic_id = value.clinic_id AND payment.id = value.payment_id WHERE value.clinic_id = charge.clinic_id AND value.charge_id = charge.id AND payment.status = 'POSTED') allocation ON true
    LEFT JOIN LATERAL (SELECT SUM(value.amount) AS refunded FROM refund_allocations value JOIN payment_allocations source ON source.id = value.payment_allocation_id AND source.clinic_id = value.clinic_id JOIN refunds refund_row ON refund_row.id = value.refund_id AND refund_row.clinic_id = value.clinic_id WHERE source.charge_id = charge.id AND refund_row.status = 'POSTED') refund ON true
    LEFT JOIN LATERAL (SELECT SUM(value.amount) AS applied FROM patient_credit_application_allocations value WHERE value.clinic_id = charge.clinic_id AND value.charge_id = charge.id) credit_application ON true;

    CREATE FUNCTION finance_assert_credit_consumption() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE source_id uuid; source_amount numeric(12,2); source_status varchar(20); consumed numeric(12,2);
    BEGIN
      source_id := COALESCE(NEW.credit_id, OLD.credit_id);
      SELECT amount, status INTO source_amount, source_status FROM patient_credits WHERE id = source_id;
      IF source_status IS DISTINCT FROM 'POSTED' THEN RAISE EXCEPTION 'patient credit source is not available' USING ERRCODE = '23514'; END IF;
      SELECT COALESCE((SELECT SUM(amount) FROM patient_credit_application_allocations WHERE credit_id = source_id), 0)
           + COALESCE((SELECT SUM(amount) FROM patient_credit_refunds WHERE credit_id = source_id), 0) INTO consumed;
      IF consumed > source_amount THEN RAISE EXCEPTION 'patient credit over-consumed' USING ERRCODE = '23514'; END IF;
      RETURN NULL;
    END $$;
    CREATE CONSTRAINT TRIGGER credit_application_source_guard AFTER INSERT OR UPDATE OR DELETE ON patient_credit_application_allocations DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance_assert_credit_consumption();
    CREATE CONSTRAINT TRIGGER credit_refund_source_guard AFTER INSERT OR UPDATE OR DELETE ON patient_credit_refunds DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance_assert_credit_consumption();

    CREATE FUNCTION finance_assert_credit_application() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE total numeric(12,2); application_amount numeric(12,2); charge_balance record; application_key uuid; payload jsonb;
    BEGIN
      payload := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
      application_key := CASE WHEN TG_TABLE_NAME = 'patient_credit_applications' THEN (payload ->> 'id')::uuid ELSE (payload ->> 'application_id')::uuid END;
      SELECT amount INTO application_amount FROM patient_credit_applications WHERE id = application_key;
      SELECT COALESCE(SUM(amount), 0) INTO total FROM patient_credit_application_allocations WHERE application_id = application_key;
      IF total <> application_amount THEN RAISE EXCEPTION 'credit application must be fully allocated' USING ERRCODE = '23514'; END IF;
      IF TG_TABLE_NAME = 'patient_credit_application_allocations' THEN
        SELECT effective_amount, net_paid INTO charge_balance FROM charge_financial_balances WHERE id = COALESCE(NEW.charge_id, OLD.charge_id);
        IF FOUND AND charge_balance.net_paid > charge_balance.effective_amount THEN RAISE EXCEPTION 'credit application exceeds charge' USING ERRCODE = '23514'; END IF;
      END IF;
      RETURN NULL;
    END $$;
    CREATE CONSTRAINT TRIGGER credit_application_allocation_guard AFTER INSERT OR UPDATE OR DELETE ON patient_credit_application_allocations DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance_assert_credit_application();
    CREATE CONSTRAINT TRIGGER credit_application_row_guard AFTER INSERT OR UPDATE OF amount ON patient_credit_applications DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance_assert_credit_application();

    CREATE TRIGGER patient_credits_patient_lock BEFORE INSERT OR UPDATE OR DELETE ON patient_credits FOR EACH ROW EXECUTE FUNCTION finance_lock_patient_scope();
    CREATE TRIGGER credit_applications_patient_lock BEFORE INSERT OR UPDATE OR DELETE ON patient_credit_applications FOR EACH ROW EXECUTE FUNCTION finance_lock_patient_scope();
    CREATE TRIGGER credit_application_allocations_patient_lock BEFORE INSERT OR UPDATE OR DELETE ON patient_credit_application_allocations FOR EACH ROW EXECUTE FUNCTION finance_lock_patient_scope();
    CREATE TRIGGER credit_refunds_patient_lock BEFORE INSERT OR UPDATE OR DELETE ON patient_credit_refunds FOR EACH ROW EXECUTE FUNCTION finance_lock_patient_scope();

    CREATE TRIGGER patient_credits_immutable BEFORE UPDATE OR DELETE ON patient_credits FOR EACH ROW EXECUTE FUNCTION finance_prevent_allocation_mutation();
    CREATE TRIGGER credit_applications_immutable BEFORE UPDATE OR DELETE ON patient_credit_applications FOR EACH ROW EXECUTE FUNCTION finance_prevent_allocation_mutation();
    CREATE TRIGGER credit_application_allocations_immutable BEFORE UPDATE OR DELETE ON patient_credit_application_allocations FOR EACH ROW EXECUTE FUNCTION finance_prevent_allocation_mutation();
    CREATE TRIGGER credit_refunds_immutable BEFORE UPDATE OR DELETE ON patient_credit_refunds FOR EACH ROW EXECUTE FUNCTION finance_prevent_allocation_mutation();

    ALTER TABLE finance_approval_requests DROP CONSTRAINT finance_approval_requests_payment_method_check;
    ALTER TABLE finance_approval_requests ALTER COLUMN payment_method DROP NOT NULL;
    ALTER TABLE finance_approval_requests ADD CONSTRAINT finance_approval_requests_payment_method_check CHECK (payment_method IS NULL OR payment_method IN (${paymentMethods.map((value) => `'${value}'`).join(",")}));
    ALTER TABLE finance_approval_requests DROP CONSTRAINT finance_requests_review_check;
    ALTER TABLE finance_approval_requests DROP CONSTRAINT finance_requests_execution_check;
    ALTER TABLE finance_approval_requests DROP CONSTRAINT finance_approval_requests_status_check;
    ALTER TABLE finance_approval_requests ALTER COLUMN category_id DROP NOT NULL;
    ALTER TABLE finance_approval_requests
      ADD COLUMN request_type varchar(40) NOT NULL DEFAULT 'CLOSED_DAY_EXPENSE',
      ADD COLUMN patient_id uuid,
      ADD COLUMN source_payment_id uuid,
      ADD COLUMN source_credit_id uuid,
      ADD COLUMN charge_id uuid,
      ADD COLUMN adjustment_type varchar(30),
      ADD COLUMN new_effective_amount numeric(12,2),
      ADD COLUMN request_version integer NOT NULL DEFAULT 1,
      ADD COLUMN approved_version integer,
      ADD COLUMN approved_by uuid,
      ADD COLUMN approved_at timestamptz,
      ADD COLUMN executed_by uuid,
      ADD COLUMN resulting_entity_type varchar(40),
      ADD COLUMN resulting_entity_id uuid,
      ADD COLUMN request_payload jsonb NOT NULL DEFAULT '{}'::jsonb;
    UPDATE finance_approval_requests SET approved_by = reviewed_by, approved_at = reviewed_at, approved_version = request_version WHERE status IN ('READY_TO_EXECUTE','EXECUTED');
    UPDATE finance_approval_requests SET executed_by = reviewed_by, resulting_entity_type = 'EXPENSE', resulting_entity_id = resulting_expense_id WHERE status = 'EXECUTED';
    ALTER TABLE finance_approval_requests
      ADD CONSTRAINT finance_requests_patient_fk FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE RESTRICT,
      ADD CONSTRAINT finance_requests_payment_fk FOREIGN KEY (clinic_id, patient_id, source_payment_id) REFERENCES payments(clinic_id, patient_id, id) ON DELETE RESTRICT,
      ADD CONSTRAINT finance_requests_credit_fk FOREIGN KEY (clinic_id, patient_id, source_credit_id) REFERENCES patient_credits(clinic_id, patient_id, id) ON DELETE RESTRICT,
      ADD CONSTRAINT finance_requests_charge_fk FOREIGN KEY (clinic_id, patient_id, charge_id) REFERENCES charges(clinic_id, patient_id, id) ON DELETE RESTRICT,
      ADD CONSTRAINT finance_requests_approver_fk FOREIGN KEY (clinic_id, approved_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      ADD CONSTRAINT finance_requests_executor_fk FOREIGN KEY (clinic_id, executed_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      ADD CONSTRAINT finance_requests_type_check CHECK (request_type IN ('CLOSED_DAY_EXPENSE','PAYMENT_REFUND','CREDIT_REFUND','DISCOUNT','WRITE_OFF','CHARGE_CORRECTION','PAYMENT_REVERSAL')),
      ADD CONSTRAINT finance_requests_status_check CHECK (status IN ('PENDING','APPROVED','READY_TO_EXECUTE','EXECUTED','REJECTED','CANCELLED')),
      ADD CONSTRAINT finance_requests_approval_check CHECK ((status IN ('PENDING','REJECTED','CANCELLED') AND approved_by IS NULL AND approved_at IS NULL AND approved_version IS NULL) OR (status IN ('APPROVED','READY_TO_EXECUTE','EXECUTED') AND approved_by IS NOT NULL AND approved_at IS NOT NULL AND approved_version = request_version)),
      ADD CONSTRAINT finance_requests_execution_v2_check CHECK ((status = 'EXECUTED' AND executed_by IS NOT NULL AND executed_at IS NOT NULL AND resulting_entity_type IS NOT NULL AND resulting_entity_id IS NOT NULL) OR (status <> 'EXECUTED' AND executed_by IS NULL AND executed_at IS NULL AND resulting_entity_type IS NULL AND resulting_entity_id IS NULL));

    ALTER TABLE services ADD COLUMN pricing_mode varchar(30) NOT NULL DEFAULT 'MANUAL_REQUIRED';
    ALTER TABLE services ADD CONSTRAINT services_pricing_mode_check CHECK (pricing_mode IN ('MANUAL_REQUIRED','APPROVED_DEFAULT'));
    ALTER TABLE visit_service_lines ADD COLUMN price_source varchar(30) NOT NULL DEFAULT 'MANUAL';
    ALTER TABLE visit_service_lines ADD CONSTRAINT visit_service_lines_price_source_check CHECK (price_source IN ('MANUAL','APPROVED_DEFAULT'));
  `);

  for (const code of permissions) {
    await knex("permissions").insert({ id: knex.raw("gen_random_uuid()"), code, description: code, is_active: true }).onConflict("code").merge({ is_active: true });
  }
  const permissionRows = await knex("permissions").select("id", "code").whereIn("code", permissions);
  const permissionIds = Object.fromEntries(permissionRows.map((row) => [row.code, row.id]));
  const roles = await knex("roles").select("id", "clinic_id", "code").whereIn("code", ["OWNER", "RECEPTION"]);
  const assignments = roles.flatMap((role) => permissions.filter((code) => role.code === "OWNER" || code !== "finance_requests.execute" || role.code === "RECEPTION").map((code) => ({ clinic_id: role.clinic_id, role_id: role.id, permission_id: permissionIds[code] })));
  if (assignments.length) await knex("role_permissions").insert(assignments).onConflict(["role_id", "permission_id"]).ignore();
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  const history = await knex("patient_credit_applications").count({ count: "*" }).first();
  const refunds = await knex("patient_credit_refunds").count({ count: "*" }).first();
  const specializedRequests = await knex("finance_approval_requests").whereNot("request_type", "CLOSED_DAY_EXPENSE").count({ count: "*" }).first();
  if (Number(history?.count ?? 0) || Number(refunds?.count ?? 0) || Number(specializedRequests?.count ?? 0)) throw new Error("Cannot roll back prepayment schema after financial history exists");
  const permissionIds = (await knex("permissions").select("id").whereIn("code", permissions)).map((row) => row.id);
  if (permissionIds.length) await knex("role_permissions").whereIn("permission_id", permissionIds).delete();
  if (permissionIds.length) await knex("permissions").whereIn("id", permissionIds).delete();
  await knex.raw(`
    DROP VIEW IF EXISTS patient_financial_balances;
    DROP VIEW IF EXISTS charge_financial_balances;
    DROP VIEW IF EXISTS patient_credit_balances;
    DROP TRIGGER IF EXISTS credit_application_source_guard ON patient_credit_application_allocations;
    DROP TRIGGER IF EXISTS credit_refund_source_guard ON patient_credit_refunds;
    DROP TRIGGER IF EXISTS credit_application_allocation_guard ON patient_credit_application_allocations;
    DROP TRIGGER IF EXISTS credit_application_row_guard ON patient_credit_applications;
    DROP TRIGGER IF EXISTS patient_credits_patient_lock ON patient_credits;
    DROP TRIGGER IF EXISTS credit_applications_patient_lock ON patient_credit_applications;
    DROP TRIGGER IF EXISTS credit_application_allocations_patient_lock ON patient_credit_application_allocations;
    DROP TRIGGER IF EXISTS credit_refunds_patient_lock ON patient_credit_refunds;
    DROP TRIGGER IF EXISTS patient_credits_immutable ON patient_credits;
    DROP TRIGGER IF EXISTS credit_applications_immutable ON patient_credit_applications;
    DROP TRIGGER IF EXISTS credit_application_allocations_immutable ON patient_credit_application_allocations;
    DROP TRIGGER IF EXISTS credit_refunds_immutable ON patient_credit_refunds;
    DROP FUNCTION IF EXISTS finance_assert_credit_application();
    DROP FUNCTION IF EXISTS finance_assert_credit_consumption();
    DROP TABLE patient_credit_refunds;
    DROP TABLE patient_credit_application_allocations;
    DROP TABLE patient_credit_applications;

    ALTER TABLE finance_approval_requests DROP CONSTRAINT finance_requests_execution_v2_check;
    ALTER TABLE finance_approval_requests DROP CONSTRAINT finance_requests_approval_check;
    ALTER TABLE finance_approval_requests DROP CONSTRAINT finance_requests_status_check;
    ALTER TABLE finance_approval_requests DROP CONSTRAINT finance_requests_type_check;
    ALTER TABLE finance_approval_requests DROP CONSTRAINT finance_requests_executor_fk;
    ALTER TABLE finance_approval_requests DROP CONSTRAINT finance_requests_approver_fk;
    ALTER TABLE finance_approval_requests DROP CONSTRAINT finance_requests_charge_fk;
    ALTER TABLE finance_approval_requests DROP CONSTRAINT finance_requests_credit_fk;
    ALTER TABLE finance_approval_requests DROP CONSTRAINT finance_requests_payment_fk;
    ALTER TABLE finance_approval_requests DROP CONSTRAINT finance_requests_patient_fk;
    ALTER TABLE patient_credits DROP CONSTRAINT patient_credits_finance_identity_unique;
    ALTER TABLE patient_credits DROP COLUMN business_date, DROP COLUMN external_reference, DROP COLUMN administrative_note;
    ALTER TABLE finance_approval_requests DROP COLUMN request_type, DROP COLUMN patient_id, DROP COLUMN source_payment_id, DROP COLUMN source_credit_id, DROP COLUMN charge_id, DROP COLUMN adjustment_type, DROP COLUMN new_effective_amount, DROP COLUMN request_version, DROP COLUMN approved_version, DROP COLUMN approved_by, DROP COLUMN approved_at, DROP COLUMN executed_by, DROP COLUMN resulting_entity_type, DROP COLUMN resulting_entity_id, DROP COLUMN request_payload;
    ALTER TABLE finance_approval_requests ALTER COLUMN category_id SET NOT NULL;
    ALTER TABLE finance_approval_requests ALTER COLUMN payment_method SET NOT NULL;
    ALTER TABLE finance_approval_requests DROP CONSTRAINT finance_approval_requests_payment_method_check;
    ALTER TABLE finance_approval_requests ADD CONSTRAINT finance_approval_requests_payment_method_check CHECK (payment_method IN ('CASH','CARD','INSTAPAY','BANK_TRANSFER'));
    ALTER TABLE finance_approval_requests ADD CONSTRAINT finance_approval_requests_status_check CHECK (status IN ('PENDING','READY_TO_EXECUTE','EXECUTED','REJECTED','CANCELLED'));
    ALTER TABLE finance_approval_requests ADD CONSTRAINT finance_requests_review_check CHECK ((status = 'PENDING' AND reviewed_by IS NULL AND reviewed_at IS NULL) OR (status <> 'PENDING' AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL));
    ALTER TABLE finance_approval_requests ADD CONSTRAINT finance_requests_execution_check CHECK ((status = 'EXECUTED' AND resulting_expense_id IS NOT NULL AND executed_at IS NOT NULL) OR (status <> 'EXECUTED' AND resulting_expense_id IS NULL AND executed_at IS NULL));

    ALTER TABLE visit_service_lines DROP CONSTRAINT visit_service_lines_price_source_check;
    ALTER TABLE visit_service_lines DROP COLUMN price_source;
    ALTER TABLE services DROP CONSTRAINT services_pricing_mode_check;
    ALTER TABLE services DROP COLUMN pricing_mode;

    ALTER TABLE payments DROP CONSTRAINT payments_method_check;
    ALTER TABLE payments ADD CONSTRAINT payments_method_check CHECK (method IN ('CASH','CARD','INSTAPAY','BANK_TRANSFER'));
    ALTER TABLE expenses DROP CONSTRAINT expenses_method_check;
    ALTER TABLE expenses ADD CONSTRAINT expenses_method_check CHECK (method IN ('CASH','CARD','INSTAPAY','BANK_TRANSFER'));
    ALTER TABLE refunds DROP CONSTRAINT refunds_method_check;
    ALTER TABLE refunds ADD CONSTRAINT refunds_method_check CHECK (method IN ('CASH','CARD','INSTAPAY','BANK_TRANSFER'));
    ALTER TABLE patient_credits DROP CONSTRAINT patient_credits_method_check;
    ALTER TABLE patient_credits ADD CONSTRAINT patient_credits_method_check CHECK (method IN ('CASH','CARD','INSTAPAY','BANK_TRANSFER'));
    ALTER TABLE supplier_payments DROP CONSTRAINT supplier_payments_method_check;
    ALTER TABLE supplier_payments ADD CONSTRAINT supplier_payments_method_check CHECK (method IN ('CASH','CARD','INSTAPAY','BANK_TRANSFER'));
    ALTER TABLE employee_compensation_adjustments DROP CONSTRAINT compensation_adjustments_payment_method_check;
    ALTER TABLE employee_compensation_adjustments ADD CONSTRAINT compensation_adjustments_payment_method_check CHECK (payment_method IS NULL OR payment_method IN ('CASH','CARD','INSTAPAY','BANK_TRANSFER'));
    ALTER TABLE finance_reference_counters DROP CONSTRAINT finance_reference_counters_type_check;
    ALTER TABLE finance_reference_counters ADD CONSTRAINT finance_reference_counters_type_check CHECK (transaction_type IN ('PAY','RFD','REV','ADJ','EXP'));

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
    LEFT JOIN LATERAL (SELECT SUM(delta_amount) AS delta FROM financial_adjustments value WHERE value.clinic_id = charge.clinic_id AND value.charge_id = charge.id) adjustment ON true
    LEFT JOIN LATERAL (SELECT SUM(value.amount) AS allocated FROM payment_allocations value JOIN payments payment ON payment.clinic_id = value.clinic_id AND payment.id = value.payment_id WHERE value.clinic_id = charge.clinic_id AND value.charge_id = charge.id AND payment.status = 'POSTED') allocation ON true
    LEFT JOIN LATERAL (SELECT SUM(value.amount) AS refunded FROM refund_allocations value JOIN payment_allocations source ON source.id = value.payment_allocation_id AND source.clinic_id = value.clinic_id JOIN refunds refund_row ON refund_row.id = value.refund_id AND refund_row.clinic_id = value.clinic_id WHERE source.charge_id = charge.id AND refund_row.status = 'POSTED') refund ON true;
    CREATE VIEW patient_financial_balances AS SELECT clinic_id, patient_id, COALESCE(SUM(effective_amount), 0)::numeric(12,2) AS effective_charges, COALESCE(SUM(net_paid), 0)::numeric(12,2) AS net_paid, COALESCE(SUM(outstanding_amount), 0)::numeric(12,2) AS outstanding_amount FROM charge_financial_balances WHERE status = 'ACTIVE' GROUP BY clinic_id, patient_id;
  `);
};
