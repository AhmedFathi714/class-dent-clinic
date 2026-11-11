/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    ALTER TABLE finance_external_refund_settlements
      ADD COLUMN evidence_format_version smallint NOT NULL DEFAULT 1,
      ADD CONSTRAINT finance_external_refund_settlements_format_check CHECK (evidence_format_version IN (1, 2));
    ALTER TABLE finance_external_refund_reconciliations
      ADD COLUMN evidence_format_version smallint NOT NULL DEFAULT 1,
      ADD CONSTRAINT finance_external_refund_reconciliations_format_check CHECK (evidence_format_version IN (1, 2));

    ALTER TABLE patient_credits
      ADD CONSTRAINT patient_credits_clinic_id_unique UNIQUE (clinic_id, id);

    CREATE TABLE finance_refund_source_policies (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      branch_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      source_payment_id uuid,
      source_credit_id uuid,
      collection_method varchar(30) NOT NULL,
      restriction varchar(30) NOT NULL,
      provenance varchar(30) NOT NULL,
      documentation_reference varchar(180),
      reason text,
      revision integer NOT NULL,
      idempotency_key varchar(160) NOT NULL,
      recorded_by uuid NOT NULL,
      recorded_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT finance_refund_source_policies_clinic_fk
        FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE RESTRICT,
      CONSTRAINT finance_refund_source_policies_branch_fk
        FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT finance_refund_source_policies_patient_fk
        FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT finance_refund_source_policies_payment_fk
        FOREIGN KEY (clinic_id, source_payment_id) REFERENCES payments(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT finance_refund_source_policies_credit_fk
        FOREIGN KEY (clinic_id, source_credit_id) REFERENCES patient_credits(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT finance_refund_source_policies_actor_fk
        FOREIGN KEY (clinic_id, recorded_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT finance_refund_source_policies_clinic_id_unique UNIQUE (clinic_id, id),
      CONSTRAINT finance_refund_source_policies_idempotency_unique UNIQUE (clinic_id, idempotency_key),
      CONSTRAINT finance_refund_source_policies_source_check CHECK (
        (source_payment_id IS NOT NULL AND source_credit_id IS NULL)
        OR (source_payment_id IS NULL AND source_credit_id IS NOT NULL)
      ),
      CONSTRAINT finance_refund_source_policies_method_check CHECK (
        collection_method IN ('CASH','CARD','INSTAPAY','BANK_TRANSFER','ELECTRONIC_WALLET')
      ),
      CONSTRAINT finance_refund_source_policies_restriction_check CHECK (
        restriction IN ('UNKNOWN','SAME_METHOD_ONLY','CASH_ONLY','INSTAPAY_ONLY','CASH_OR_INSTAPAY')
      ),
      CONSTRAINT finance_refund_source_policies_provenance_check CHECK (
        provenance IN ('SYSTEM_V1','OWNER_DOCUMENTED')
      ),
      CONSTRAINT finance_refund_source_policies_documentation_check CHECK (
        (provenance = 'SYSTEM_V1' AND documentation_reference IS NULL AND reason IS NULL)
        OR
        (provenance = 'OWNER_DOCUMENTED'
          AND documentation_reference IS NOT NULL
          AND length(trim(documentation_reference)) >= 4
          AND reason IS NOT NULL
          AND length(trim(reason)) >= 4)
      ),
      CONSTRAINT finance_refund_source_policies_revision_check CHECK (revision > 0)
    );
    CREATE UNIQUE INDEX finance_refund_source_policies_payment_revision_unique
      ON finance_refund_source_policies (clinic_id, source_payment_id, revision)
      WHERE source_payment_id IS NOT NULL;
    CREATE UNIQUE INDEX finance_refund_source_policies_credit_revision_unique
      ON finance_refund_source_policies (clinic_id, source_credit_id, revision)
      WHERE source_credit_id IS NOT NULL;
    CREATE INDEX finance_refund_source_policies_payment_latest_idx
      ON finance_refund_source_policies (clinic_id, source_payment_id, revision DESC)
      WHERE source_payment_id IS NOT NULL;
    CREATE INDEX finance_refund_source_policies_credit_latest_idx
      ON finance_refund_source_policies (clinic_id, source_credit_id, revision DESC)
      WHERE source_credit_id IS NOT NULL;
    CREATE OR REPLACE FUNCTION finance_validate_refund_source_policy()
    RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE source_branch uuid;
    DECLARE source_patient uuid;
    DECLARE source_method varchar(30);
    BEGIN
      IF NEW.source_payment_id IS NOT NULL THEN
        SELECT branch_id, patient_id, method INTO source_branch, source_patient, source_method
          FROM payments WHERE clinic_id = NEW.clinic_id AND id = NEW.source_payment_id;
      ELSE
        SELECT branch_id, patient_id, method INTO source_branch, source_patient, source_method
          FROM patient_credits WHERE clinic_id = NEW.clinic_id AND id = NEW.source_credit_id;
      END IF;
      IF NOT FOUND OR source_branch IS DISTINCT FROM NEW.branch_id OR source_patient IS DISTINCT FROM NEW.patient_id OR source_method IS DISTINCT FROM NEW.collection_method THEN
        RAISE EXCEPTION 'Refund source policy does not match its financial source' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER finance_refund_source_policies_source_guard
      BEFORE INSERT ON finance_refund_source_policies
      FOR EACH ROW EXECUTE FUNCTION finance_validate_refund_source_policy();
    CREATE TRIGGER finance_refund_source_policies_immutable
      BEFORE UPDATE OR DELETE ON finance_refund_source_policies
      FOR EACH ROW EXECUTE FUNCTION finance_prevent_allocation_mutation();

    ALTER TABLE finance_approval_requests
      ADD COLUMN refund_source_policy_id uuid,
      ADD CONSTRAINT finance_requests_refund_source_policy_fk
        FOREIGN KEY (clinic_id, refund_source_policy_id)
        REFERENCES finance_refund_source_policies(clinic_id, id) ON DELETE RESTRICT;
    CREATE INDEX finance_requests_refund_source_policy_idx
      ON finance_approval_requests (clinic_id, refund_source_policy_id)
      WHERE refund_source_policy_id IS NOT NULL;

    ALTER TABLE refunds
      ADD COLUMN refund_source_policy_id uuid,
      ADD CONSTRAINT refunds_refund_source_policy_fk
        FOREIGN KEY (clinic_id, refund_source_policy_id)
        REFERENCES finance_refund_source_policies(clinic_id, id) ON DELETE RESTRICT;
    ALTER TABLE patient_credit_refunds
      ADD COLUMN refund_source_policy_id uuid,
      ADD CONSTRAINT patient_credit_refunds_refund_source_policy_fk
        FOREIGN KEY (clinic_id, refund_source_policy_id)
        REFERENCES finance_refund_source_policies(clinic_id, id) ON DELETE RESTRICT;

    CREATE OR REPLACE FUNCTION finance_validate_refund_source_policy_link()
    RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE policy finance_refund_source_policies%ROWTYPE;
    DECLARE row_data jsonb;
    BEGIN
      IF NEW.refund_source_policy_id IS NULL THEN RETURN NEW; END IF;
      row_data := to_jsonb(NEW);
      SELECT * INTO policy
        FROM finance_refund_source_policies
        WHERE clinic_id = NEW.clinic_id AND id = NEW.refund_source_policy_id;
      IF NOT FOUND THEN RAISE EXCEPTION 'Refund source policy does not exist' USING ERRCODE = '23514'; END IF;
      IF TG_TABLE_NAME = 'finance_approval_requests' THEN
        IF row_data->>'request_type' = 'PAYMENT_REFUND' AND (
          policy.source_payment_id::text IS DISTINCT FROM row_data->>'source_payment_id' OR
          policy.source_credit_id IS NOT NULL
        ) THEN RAISE EXCEPTION 'Refund policy does not match payment source' USING ERRCODE = '23514'; END IF;
        IF row_data->>'request_type' = 'CREDIT_REFUND' AND (
          policy.source_credit_id::text IS DISTINCT FROM row_data->>'source_credit_id' OR
          policy.source_payment_id IS NOT NULL
        ) THEN RAISE EXCEPTION 'Refund policy does not match credit source' USING ERRCODE = '23514'; END IF;
      ELSIF TG_TABLE_NAME = 'refunds' AND policy.source_payment_id::text IS DISTINCT FROM row_data->>'payment_id' THEN
        RAISE EXCEPTION 'Refund policy does not match payment source' USING ERRCODE = '23514';
      ELSIF TG_TABLE_NAME = 'patient_credit_refunds' AND policy.source_credit_id::text IS DISTINCT FROM row_data->>'credit_id' THEN
        RAISE EXCEPTION 'Refund policy does not match credit source' USING ERRCODE = '23514';
      END IF;
      IF policy.branch_id IS DISTINCT FROM NEW.branch_id OR policy.patient_id IS DISTINCT FROM NEW.patient_id THEN
        RAISE EXCEPTION 'Refund policy scope does not match refund scope' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER finance_requests_refund_source_policy_guard
      BEFORE INSERT OR UPDATE OF refund_source_policy_id, source_payment_id, source_credit_id, branch_id, patient_id
      ON finance_approval_requests FOR EACH ROW
      EXECUTE FUNCTION finance_validate_refund_source_policy_link();
    CREATE TRIGGER refunds_refund_source_policy_guard
      BEFORE INSERT OR UPDATE OF refund_source_policy_id, payment_id, branch_id, patient_id
      ON refunds FOR EACH ROW
      EXECUTE FUNCTION finance_validate_refund_source_policy_link();
    CREATE TRIGGER patient_credit_refunds_refund_source_policy_guard
      BEFORE INSERT OR UPDATE OF refund_source_policy_id, credit_id, branch_id, patient_id
      ON patient_credit_refunds FOR EACH ROW
      EXECUTE FUNCTION finance_validate_refund_source_policy_link();
  `);
};

exports.down = async function down() {
  throw new Error("Refund evidence versions and provider-policy provenance are immutable financial controls and cannot be rolled back safely");
};
