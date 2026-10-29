/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    CREATE TABLE supplier_payment_evidence_claims (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      supplier_id uuid NOT NULL,
      branch_id uuid NOT NULL,
      supplier_payment_id uuid NOT NULL,
      method varchar(30) NOT NULL,
      normalized_reference varchar(180) NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT supplier_payment_evidence_claims_payment_fk
        FOREIGN KEY (clinic_id, supplier_id, branch_id, supplier_payment_id)
        REFERENCES supplier_payments(clinic_id, supplier_id, branch_id, id) ON DELETE RESTRICT,
      CONSTRAINT supplier_payment_evidence_claims_method_check
        CHECK (method IN ('CASH','CARD','INSTAPAY','BANK_TRANSFER','ELECTRONIC_WALLET')),
      CONSTRAINT supplier_payment_evidence_claims_reference_check
        CHECK (length(btrim(normalized_reference)) > 0)
    );
    CREATE UNIQUE INDEX supplier_payment_evidence_active_unique
      ON supplier_payment_evidence_claims (clinic_id, branch_id, method, normalized_reference);
    CREATE UNIQUE INDEX supplier_payment_evidence_active_payment_unique
      ON supplier_payment_evidence_claims (supplier_payment_id);

    ALTER TABLE supplier_payments
      ADD CONSTRAINT supplier_payments_erp_evidence_check
      CHECK (record_origin <> 'ERP_V1' OR external_reference IS NOT NULL) NOT VALID;

    CREATE OR REPLACE FUNCTION normalize_supplier_payment_evidence(value text)
    RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
      SELECT upper(btrim(regexp_replace(value, '\\s+', ' ', 'g')))
    $$;

    INSERT INTO supplier_payment_evidence_claims (
      clinic_id, supplier_id, branch_id, supplier_payment_id, method, normalized_reference
    )
    SELECT payment.clinic_id, payment.supplier_id, payment.branch_id, payment.id, payment.method,
      normalize_supplier_payment_evidence(payment.external_reference)
    FROM supplier_payments payment
    LEFT JOIN supplier_payment_reversals reversal ON reversal.supplier_payment_id = payment.id
    WHERE payment.record_origin = 'ERP_V1'
      AND payment.external_reference IS NOT NULL
      AND reversal.id IS NULL;

    CREATE OR REPLACE FUNCTION claim_supplier_payment_evidence()
    RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE
      existing_claim supplier_payment_evidence_claims%ROWTYPE;
      correction_payment_id text;
      normalized_evidence text;
    BEGIN
      IF NEW.record_origin = 'ERP_V1' THEN
        normalized_evidence := normalize_supplier_payment_evidence(NEW.external_reference);
        correction_payment_id := current_setting('class_dent.supplier_correction_payment_id', true);
        SELECT * INTO existing_claim
          FROM supplier_payment_evidence_claims
          WHERE clinic_id = NEW.clinic_id
            AND branch_id = NEW.branch_id
            AND method = NEW.method
            AND normalized_reference = normalized_evidence
          FOR UPDATE;
        IF FOUND THEN
          IF correction_payment_id IS NULL OR existing_claim.supplier_payment_id::text <> correction_payment_id THEN
            RAISE EXCEPTION 'supplier payment evidence is already claimed'
              USING ERRCODE = '23505', CONSTRAINT = 'supplier_payment_evidence_active_unique';
          END IF;
          UPDATE supplier_payment_evidence_claims
            SET supplier_id = NEW.supplier_id,
                branch_id = NEW.branch_id,
                supplier_payment_id = NEW.id,
                method = NEW.method,
                normalized_reference = normalized_evidence
            WHERE id = existing_claim.id;
        ELSE
          INSERT INTO supplier_payment_evidence_claims (
            clinic_id, supplier_id, branch_id, supplier_payment_id, method, normalized_reference
          ) VALUES (
            NEW.clinic_id,
            NEW.supplier_id,
            NEW.branch_id,
            NEW.id,
            NEW.method,
            normalized_evidence
          );
        END IF;
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER supplier_payments_evidence_claim
      AFTER INSERT ON supplier_payments
      FOR EACH ROW EXECUTE FUNCTION claim_supplier_payment_evidence();

    ALTER TABLE supplier_payment_reversals
      ADD COLUMN replacement_supplier_id uuid,
      ADD COLUMN replacement_branch_id uuid;
    UPDATE supplier_payment_reversals
      SET replacement_supplier_id = supplier_id,
          replacement_branch_id = branch_id
      WHERE replacement_payment_id IS NOT NULL;
    ALTER TABLE supplier_payment_reversals
      DROP CONSTRAINT supplier_payment_reversals_replacement_fk,
      ADD CONSTRAINT supplier_payment_reversals_replacement_fk
        FOREIGN KEY (clinic_id, replacement_supplier_id, replacement_branch_id, replacement_payment_id)
        REFERENCES supplier_payments(clinic_id, supplier_id, branch_id, id) ON DELETE RESTRICT,
      ADD CONSTRAINT supplier_payment_reversals_replacement_scope_check
        CHECK (
          (replacement_payment_id IS NULL AND replacement_supplier_id IS NULL AND replacement_branch_id IS NULL)
          OR
          (replacement_payment_id IS NOT NULL AND replacement_supplier_id IS NOT NULL AND replacement_branch_id IS NOT NULL)
        );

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
        SELECT amount, record_origin INTO payment_amount, payment_origin FROM supplier_payments
          WHERE clinic_id = NEW.clinic_id AND id = NEW.supplier_payment_id FOR UPDATE;
        SELECT amount, record_origin INTO invoice_amount, invoice_origin FROM supplier_invoices
          WHERE clinic_id = NEW.clinic_id AND id = NEW.supplier_invoice_id FOR UPDATE;
        IF payment_origin <> 'ERP_V1' OR invoice_origin <> 'ERP_V1' THEN
          RAISE EXCEPTION 'legacy supplier finance rows cannot be allocated' USING ERRCODE = '23514';
        END IF;
        IF EXISTS (SELECT 1 FROM supplier_payment_reversals WHERE supplier_payment_id = NEW.supplier_payment_id) THEN
          RAISE EXCEPTION 'reversed supplier payment cannot be allocated' USING ERRCODE = '23514';
        END IF;
        SELECT coalesce(sum(allocation.amount), 0) INTO allocated_to_payment
          FROM supplier_payment_allocations allocation
          LEFT JOIN supplier_payment_allocation_reversals reversal ON reversal.supplier_payment_allocation_id = allocation.id
          WHERE allocation.clinic_id = NEW.clinic_id AND allocation.supplier_payment_id = NEW.supplier_payment_id AND reversal.id IS NULL;
        SELECT coalesce(sum(amount), 0) INTO refunded_from_payment FROM supplier_refunds
          WHERE clinic_id = NEW.clinic_id AND supplier_payment_id = NEW.supplier_payment_id;
        SELECT coalesce(sum(allocation.amount), 0) INTO allocated_to_invoice
          FROM supplier_payment_allocations allocation
          LEFT JOIN supplier_payment_allocation_reversals reversal ON reversal.supplier_payment_allocation_id = allocation.id
          WHERE allocation.clinic_id = NEW.clinic_id AND allocation.supplier_invoice_id = NEW.supplier_invoice_id AND reversal.id IS NULL;
        IF allocated_to_payment + refunded_from_payment + NEW.amount > payment_amount THEN
          RAISE EXCEPTION 'supplier payment allocation exceeds unallocated amount' USING ERRCODE = '23514';
        END IF;
        IF allocated_to_invoice + NEW.amount > invoice_amount THEN
          RAISE EXCEPTION 'supplier payment allocation exceeds invoice amount' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END IF;

      IF TG_TABLE_NAME = 'supplier_refunds' THEN
        PERFORM pg_advisory_xact_lock(hashtextextended('supplier-payment:' || NEW.clinic_id || ':' || NEW.supplier_payment_id, 0));
        SELECT amount, record_origin INTO payment_amount, payment_origin FROM supplier_payments
          WHERE clinic_id = NEW.clinic_id AND id = NEW.supplier_payment_id FOR UPDATE;
        IF payment_origin <> 'ERP_V1' OR EXISTS (SELECT 1 FROM supplier_payment_reversals WHERE supplier_payment_id = NEW.supplier_payment_id) THEN
          RAISE EXCEPTION 'supplier refund requires an active ERP payment' USING ERRCODE = '23514';
        END IF;
        SELECT coalesce(sum(allocation.amount), 0) INTO allocated_to_payment
          FROM supplier_payment_allocations allocation
          LEFT JOIN supplier_payment_allocation_reversals reversal ON reversal.supplier_payment_allocation_id = allocation.id
          WHERE allocation.clinic_id = NEW.clinic_id AND allocation.supplier_payment_id = NEW.supplier_payment_id AND reversal.id IS NULL;
        SELECT coalesce(sum(amount), 0) INTO refunded_from_payment FROM supplier_refunds
          WHERE clinic_id = NEW.clinic_id AND supplier_payment_id = NEW.supplier_payment_id;
        IF allocated_to_payment + refunded_from_payment + NEW.amount > payment_amount THEN
          RAISE EXCEPTION 'supplier refund exceeds unallocated amount' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END IF;

      IF TG_TABLE_NAME = 'supplier_payment_reversals' THEN
        PERFORM pg_advisory_xact_lock(hashtextextended('supplier-payment:' || NEW.clinic_id || ':' || NEW.supplier_payment_id, 0));
        PERFORM 1 FROM supplier_payments
          WHERE clinic_id = NEW.clinic_id AND id = NEW.supplier_payment_id AND record_origin = 'ERP_V1' FOR UPDATE;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'supplier payment reversal requires an ERP payment' USING ERRCODE = '23514';
        END IF;
        IF EXISTS (
          SELECT 1 FROM supplier_payment_allocations allocation
          LEFT JOIN supplier_payment_allocation_reversals reversal ON reversal.supplier_payment_allocation_id = allocation.id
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
  `);
};

exports.down = async function down() {
  throw new Error("Supplier payment evidence and correction history are irreversible");
};
