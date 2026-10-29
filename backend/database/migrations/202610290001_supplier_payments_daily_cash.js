/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    ALTER TABLE supplier_invoices
      ADD COLUMN branch_id uuid,
      ADD COLUMN internal_reference varchar(40),
      ADD COLUMN record_origin varchar(30);
    UPDATE supplier_invoices SET record_origin = 'LEGACY_UNRECONCILED';
    ALTER TABLE supplier_invoices
      ALTER COLUMN record_origin SET NOT NULL,
      ALTER COLUMN record_origin SET DEFAULT 'ERP_V1',
      ADD CONSTRAINT supplier_invoices_branch_fk
        FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      ADD CONSTRAINT supplier_invoices_finance_identity_unique
        UNIQUE (clinic_id, supplier_id, branch_id, id),
      ADD CONSTRAINT supplier_invoices_origin_check
        CHECK (record_origin IN ('LEGACY_UNRECONCILED', 'ERP_V1')),
      ADD CONSTRAINT supplier_invoices_erp_provenance_check
        CHECK (record_origin = 'LEGACY_UNRECONCILED' OR (branch_id IS NOT NULL AND internal_reference IS NOT NULL));
    CREATE UNIQUE INDEX supplier_invoices_internal_reference_unique
      ON supplier_invoices (clinic_id, internal_reference)
      WHERE internal_reference IS NOT NULL;
    CREATE INDEX supplier_invoices_branch_date_idx
      ON supplier_invoices (clinic_id, branch_id, invoice_date DESC)
      WHERE branch_id IS NOT NULL;

    ALTER TABLE supplier_payments
      ADD COLUMN branch_id uuid,
      ADD COLUMN payment_date date,
      ADD COLUMN business_date date,
      ADD COLUMN internal_reference varchar(40),
      ADD COLUMN external_reference varchar(180),
      ADD COLUMN record_origin varchar(30);
    UPDATE supplier_payments SET record_origin = 'LEGACY_UNRECONCILED';
    ALTER TABLE supplier_payments
      ALTER COLUMN record_origin SET NOT NULL,
      ALTER COLUMN record_origin SET DEFAULT 'ERP_V1',
      ADD CONSTRAINT supplier_payments_branch_fk
        FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      ADD CONSTRAINT supplier_payments_finance_identity_unique
        UNIQUE (clinic_id, supplier_id, branch_id, id),
      ADD CONSTRAINT supplier_payments_origin_check
        CHECK (record_origin IN ('LEGACY_UNRECONCILED', 'ERP_V1')),
      ADD CONSTRAINT supplier_payments_erp_provenance_check
        CHECK (
          record_origin = 'LEGACY_UNRECONCILED'
          OR (
            branch_id IS NOT NULL
            AND payment_date IS NOT NULL
            AND business_date IS NOT NULL
            AND internal_reference IS NOT NULL
          )
        );
    ALTER TABLE supplier_payments
      DROP CONSTRAINT supplier_payments_method_check,
      ADD CONSTRAINT supplier_payments_method_check
        CHECK (method IN ('CASH','CARD','INSTAPAY','BANK_TRANSFER','ELECTRONIC_WALLET'));
    CREATE UNIQUE INDEX supplier_payments_internal_reference_unique
      ON supplier_payments (clinic_id, internal_reference)
      WHERE internal_reference IS NOT NULL;
    CREATE INDEX supplier_payments_branch_business_date_idx
      ON supplier_payments (clinic_id, branch_id, business_date, occurred_at)
      WHERE branch_id IS NOT NULL;

    CREATE TABLE supplier_payment_allocations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      supplier_id uuid NOT NULL,
      branch_id uuid NOT NULL,
      supplier_payment_id uuid NOT NULL,
      supplier_invoice_id uuid NOT NULL,
      amount numeric(14,2) NOT NULL,
      idempotency_key varchar(160) NOT NULL,
      created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT supplier_payment_allocations_payment_fk
        FOREIGN KEY (clinic_id, supplier_id, branch_id, supplier_payment_id)
        REFERENCES supplier_payments(clinic_id, supplier_id, branch_id, id) ON DELETE RESTRICT,
      CONSTRAINT supplier_payment_allocations_invoice_fk
        FOREIGN KEY (clinic_id, supplier_id, branch_id, supplier_invoice_id)
        REFERENCES supplier_invoices(clinic_id, supplier_id, branch_id, id) ON DELETE RESTRICT,
      CONSTRAINT supplier_payment_allocations_actor_fk
        FOREIGN KEY (clinic_id, created_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT supplier_payment_allocations_scope_identity_unique
        UNIQUE (clinic_id, supplier_id, branch_id, id),
      CONSTRAINT supplier_payment_allocations_exact_identity_unique
        UNIQUE (clinic_id, supplier_id, branch_id, id, supplier_payment_id, supplier_invoice_id),
      CONSTRAINT supplier_payment_allocations_command_target_unique
        UNIQUE (clinic_id, idempotency_key, supplier_invoice_id),
      CONSTRAINT supplier_payment_allocations_amount_check CHECK (amount > 0)
    );
    CREATE INDEX supplier_payment_allocations_payment_idx
      ON supplier_payment_allocations (clinic_id, supplier_payment_id, created_at);
    CREATE INDEX supplier_payment_allocations_invoice_idx
      ON supplier_payment_allocations (clinic_id, supplier_invoice_id, created_at);

    CREATE TABLE supplier_payment_allocation_reversals (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      supplier_id uuid NOT NULL,
      branch_id uuid NOT NULL,
      supplier_payment_id uuid NOT NULL,
      supplier_invoice_id uuid NOT NULL,
      supplier_payment_allocation_id uuid NOT NULL,
      reference_number varchar(40) NOT NULL,
      idempotency_key varchar(160) NOT NULL,
      reason text NOT NULL,
      reversed_by uuid NOT NULL,
      reversed_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT supplier_allocation_reversals_allocation_fk
        FOREIGN KEY (clinic_id, supplier_id, branch_id, supplier_payment_allocation_id, supplier_payment_id, supplier_invoice_id)
        REFERENCES supplier_payment_allocations(clinic_id, supplier_id, branch_id, id, supplier_payment_id, supplier_invoice_id) ON DELETE RESTRICT,
      CONSTRAINT supplier_allocation_reversals_payment_fk
        FOREIGN KEY (clinic_id, supplier_id, branch_id, supplier_payment_id)
        REFERENCES supplier_payments(clinic_id, supplier_id, branch_id, id) ON DELETE RESTRICT,
      CONSTRAINT supplier_allocation_reversals_invoice_fk
        FOREIGN KEY (clinic_id, supplier_id, branch_id, supplier_invoice_id)
        REFERENCES supplier_invoices(clinic_id, supplier_id, branch_id, id) ON DELETE RESTRICT,
      CONSTRAINT supplier_allocation_reversals_actor_fk
        FOREIGN KEY (clinic_id, reversed_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT supplier_allocation_reversals_allocation_unique UNIQUE (supplier_payment_allocation_id),
      CONSTRAINT supplier_allocation_reversals_reference_unique UNIQUE (clinic_id, reference_number),
      CONSTRAINT supplier_allocation_reversals_idempotency_unique UNIQUE (clinic_id, idempotency_key),
      CONSTRAINT supplier_allocation_reversals_reason_check CHECK (length(btrim(reason)) > 0)
    );

    CREATE TABLE supplier_payment_reversals (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      supplier_id uuid NOT NULL,
      branch_id uuid NOT NULL,
      supplier_payment_id uuid NOT NULL,
      replacement_payment_id uuid,
      reference_number varchar(40) NOT NULL,
      idempotency_key varchar(160) NOT NULL,
      reason text NOT NULL,
      reversed_by uuid NOT NULL,
      reversed_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT supplier_payment_reversals_payment_fk
        FOREIGN KEY (clinic_id, supplier_id, branch_id, supplier_payment_id)
        REFERENCES supplier_payments(clinic_id, supplier_id, branch_id, id) ON DELETE RESTRICT,
      CONSTRAINT supplier_payment_reversals_replacement_fk
        FOREIGN KEY (clinic_id, supplier_id, branch_id, replacement_payment_id)
        REFERENCES supplier_payments(clinic_id, supplier_id, branch_id, id) ON DELETE RESTRICT,
      CONSTRAINT supplier_payment_reversals_actor_fk
        FOREIGN KEY (clinic_id, reversed_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT supplier_payment_reversals_payment_unique UNIQUE (supplier_payment_id),
      CONSTRAINT supplier_payment_reversals_reference_unique UNIQUE (clinic_id, reference_number),
      CONSTRAINT supplier_payment_reversals_idempotency_unique UNIQUE (clinic_id, idempotency_key),
      CONSTRAINT supplier_payment_reversals_reason_check CHECK (length(btrim(reason)) > 0),
      CONSTRAINT supplier_payment_reversals_replacement_check CHECK (replacement_payment_id IS NULL OR replacement_payment_id <> supplier_payment_id)
    );
    CREATE INDEX supplier_payment_reversals_branch_time_idx
      ON supplier_payment_reversals (clinic_id, branch_id, reversed_at);

    CREATE TABLE supplier_refunds (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      supplier_id uuid NOT NULL,
      branch_id uuid NOT NULL,
      supplier_payment_id uuid NOT NULL,
      amount numeric(14,2) NOT NULL,
      method varchar(30) NOT NULL,
      refund_date date NOT NULL,
      business_date date NOT NULL,
      reference_number varchar(40) NOT NULL,
      external_reference varchar(180),
      idempotency_key varchar(160) NOT NULL,
      created_by uuid NOT NULL,
      occurred_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT supplier_refunds_payment_fk
        FOREIGN KEY (clinic_id, supplier_id, branch_id, supplier_payment_id)
        REFERENCES supplier_payments(clinic_id, supplier_id, branch_id, id) ON DELETE RESTRICT,
      CONSTRAINT supplier_refunds_actor_fk
        FOREIGN KEY (clinic_id, created_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT supplier_refunds_amount_check CHECK (amount > 0),
      CONSTRAINT supplier_refunds_method_check CHECK (method IN ('CASH','CARD','INSTAPAY','BANK_TRANSFER','ELECTRONIC_WALLET')),
      CONSTRAINT supplier_refunds_reference_unique UNIQUE (clinic_id, reference_number),
      CONSTRAINT supplier_refunds_idempotency_unique UNIQUE (clinic_id, idempotency_key)
    );
    CREATE INDEX supplier_refunds_branch_business_date_idx
      ON supplier_refunds (clinic_id, branch_id, business_date, occurred_at);

    CREATE OR REPLACE FUNCTION enforce_supplier_finance_bounds()
    RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE
      payment_amount numeric(14,2);
      payment_origin varchar(30);
      invoice_amount numeric(14,2);
      invoice_origin varchar(30);
      allocated_to_payment numeric(14,2);
      allocated_to_invoice numeric(14,2);
      refunded_from_payment numeric(14,2);
    BEGIN
      IF TG_TABLE_NAME = 'supplier_payment_allocations' THEN
        PERFORM pg_advisory_xact_lock(hashtextextended('supplier-payment:' || NEW.clinic_id || ':' || NEW.supplier_payment_id, 0));
        PERFORM pg_advisory_xact_lock(hashtextextended('supplier-invoice:' || NEW.clinic_id || ':' || NEW.supplier_invoice_id, 0));
        SELECT amount, record_origin INTO payment_amount, payment_origin
          FROM supplier_payments
          WHERE clinic_id = NEW.clinic_id AND id = NEW.supplier_payment_id
          FOR UPDATE;
        SELECT amount, record_origin INTO invoice_amount, invoice_origin
          FROM supplier_invoices
          WHERE clinic_id = NEW.clinic_id AND id = NEW.supplier_invoice_id
          FOR UPDATE;
        IF payment_origin <> 'ERP_V1' OR invoice_origin <> 'ERP_V1' THEN
          RAISE EXCEPTION 'legacy supplier finance rows cannot be allocated' USING ERRCODE = '23514';
        END IF;
        IF EXISTS (SELECT 1 FROM supplier_payment_reversals WHERE supplier_payment_id = NEW.supplier_payment_id) THEN
          RAISE EXCEPTION 'reversed supplier payment cannot be allocated' USING ERRCODE = '23514';
        END IF;
        SELECT coalesce(sum(allocation.amount), 0) INTO allocated_to_payment
          FROM supplier_payment_allocations allocation
          LEFT JOIN supplier_payment_allocation_reversals reversal
            ON reversal.supplier_payment_allocation_id = allocation.id
          WHERE allocation.clinic_id = NEW.clinic_id
            AND allocation.supplier_payment_id = NEW.supplier_payment_id
            AND reversal.id IS NULL;
        SELECT coalesce(sum(amount), 0) INTO refunded_from_payment
          FROM supplier_refunds
          WHERE clinic_id = NEW.clinic_id AND supplier_payment_id = NEW.supplier_payment_id;
        SELECT coalesce(sum(allocation.amount), 0) INTO allocated_to_invoice
          FROM supplier_payment_allocations allocation
          LEFT JOIN supplier_payment_allocation_reversals reversal
            ON reversal.supplier_payment_allocation_id = allocation.id
          WHERE allocation.clinic_id = NEW.clinic_id
            AND allocation.supplier_invoice_id = NEW.supplier_invoice_id
            AND reversal.id IS NULL;
        IF allocated_to_payment + refunded_from_payment + NEW.amount > payment_amount THEN
          RAISE EXCEPTION 'supplier payment allocation exceeds payment amount' USING ERRCODE = '23514';
        END IF;
        IF allocated_to_invoice + NEW.amount > invoice_amount THEN
          RAISE EXCEPTION 'supplier payment allocation exceeds invoice amount' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END IF;

      IF TG_TABLE_NAME = 'supplier_refunds' THEN
        PERFORM pg_advisory_xact_lock(hashtextextended('supplier-payment:' || NEW.clinic_id || ':' || NEW.supplier_payment_id, 0));
        SELECT amount, record_origin INTO payment_amount, payment_origin
          FROM supplier_payments
          WHERE clinic_id = NEW.clinic_id AND id = NEW.supplier_payment_id
          FOR UPDATE;
        IF payment_origin <> 'ERP_V1' OR EXISTS (SELECT 1 FROM supplier_payment_reversals WHERE supplier_payment_id = NEW.supplier_payment_id) THEN
          RAISE EXCEPTION 'supplier refund requires an active ERP payment' USING ERRCODE = '23514';
        END IF;
        SELECT coalesce(sum(amount), 0) INTO refunded_from_payment
          FROM supplier_refunds
          WHERE clinic_id = NEW.clinic_id AND supplier_payment_id = NEW.supplier_payment_id;
        IF refunded_from_payment + NEW.amount > payment_amount THEN
          RAISE EXCEPTION 'supplier refunds exceed payment amount' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END IF;

      IF TG_TABLE_NAME = 'supplier_payment_reversals' THEN
        PERFORM pg_advisory_xact_lock(hashtextextended('supplier-payment:' || NEW.clinic_id || ':' || NEW.supplier_payment_id, 0));
        PERFORM 1 FROM supplier_payments
          WHERE clinic_id = NEW.clinic_id AND id = NEW.supplier_payment_id AND record_origin = 'ERP_V1'
          FOR UPDATE;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'supplier payment reversal requires an ERP payment' USING ERRCODE = '23514';
        END IF;
        IF EXISTS (
          SELECT 1 FROM supplier_payment_allocations allocation
          LEFT JOIN supplier_payment_allocation_reversals reversal
            ON reversal.supplier_payment_allocation_id = allocation.id
          WHERE allocation.supplier_payment_id = NEW.supplier_payment_id AND reversal.id IS NULL
        ) THEN
          RAISE EXCEPTION 'supplier payment allocations must be reversed first' USING ERRCODE = '23514';
        END IF;
        IF EXISTS (SELECT 1 FROM supplier_refunds WHERE supplier_payment_id = NEW.supplier_payment_id) THEN
          RAISE EXCEPTION 'refunded supplier payment cannot be reversed as an entry error' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END IF;

      RETURN NEW;
    END;
    $$;

    CREATE TRIGGER supplier_payment_allocations_bounds_guard
      BEFORE INSERT OR UPDATE ON supplier_payment_allocations
      FOR EACH ROW EXECUTE FUNCTION enforce_supplier_finance_bounds();
    CREATE TRIGGER supplier_refunds_bounds_guard
      BEFORE INSERT OR UPDATE ON supplier_refunds
      FOR EACH ROW EXECUTE FUNCTION enforce_supplier_finance_bounds();
    CREATE TRIGGER supplier_payment_reversals_bounds_guard
      BEFORE INSERT OR UPDATE ON supplier_payment_reversals
      FOR EACH ROW EXECUTE FUNCTION enforce_supplier_finance_bounds();

    ALTER TABLE finance_reference_counters DROP CONSTRAINT finance_reference_counters_type_check;
    ALTER TABLE finance_reference_counters ADD CONSTRAINT finance_reference_counters_type_check
      CHECK (transaction_type IN ('PAY','RFD','REV','ADJ','EXP','CRD','CAP','CRF','CSH','SIV','SPY','SAL','SPR','SRF'));
  `);
};

exports.down = async function down() {
  throw new Error("Supplier financial history is irreversible and cannot be rolled back safely");
};
