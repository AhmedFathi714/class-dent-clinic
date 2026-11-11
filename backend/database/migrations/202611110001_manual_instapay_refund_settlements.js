/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex("role_permissions as mapping")
    .whereExists(function nonOwnerRole() {
      this.select(knex.raw("1"))
        .from("roles as role")
        .whereRaw("role.id = mapping.role_id")
        .whereRaw("role.clinic_id = mapping.clinic_id")
        .whereNot("role.code", "OWNER");
    })
    .whereExists(function protectedFinancePermission() {
      this.select(knex.raw("1"))
        .from("permissions as permission")
        .whereRaw("permission.id = mapping.permission_id")
        .whereIn("permission.code", ["finance_requests.review", "finance_requests.execute"]);
    })
    .delete();

  await knex.raw(`
    CREATE TABLE finance_external_refund_settlements (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      branch_id uuid NOT NULL,
      request_id uuid NOT NULL,
      provider varchar(30) NOT NULL DEFAULT 'INSTAPAY',
      outcome varchar(20) NOT NULL,
      amount numeric(12,2) NOT NULL,
      currency char(3) NOT NULL DEFAULT 'EGP',
      transferred_at timestamptz,
      transfer_reference_hash char(64),
      sending_account_hash char(64),
      transfer_reference_masked varchar(40),
      recipient_identifier_masked varchar(40),
      sending_account_masked varchar(40),
      encrypted_payload text,
      encryption_iv varchar(32),
      encryption_auth_tag varchar(32),
      encryption_key_version smallint,
      recorded_by uuid NOT NULL,
      attested_by uuid,
      attested_at timestamptz,
      failure_reason text,
      idempotency_key varchar(160) NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT finance_external_refund_settlements_clinic_fk
        FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE RESTRICT,
      CONSTRAINT finance_external_refund_settlements_branch_fk
        FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT finance_external_refund_settlements_request_fk
        FOREIGN KEY (clinic_id, request_id) REFERENCES finance_approval_requests(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT finance_external_refund_settlements_recorder_fk
        FOREIGN KEY (clinic_id, recorded_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT finance_external_refund_settlements_attestor_fk
        FOREIGN KEY (clinic_id, attested_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT finance_external_refund_settlements_clinic_id_unique UNIQUE (clinic_id, id),
      CONSTRAINT finance_external_refund_settlements_idempotency_unique UNIQUE (clinic_id, idempotency_key),
      CONSTRAINT finance_external_refund_settlements_provider_check CHECK (provider = 'INSTAPAY'),
      CONSTRAINT finance_external_refund_settlements_outcome_check CHECK (outcome IN ('FAILED','COMPLETED')),
      CONSTRAINT finance_external_refund_settlements_amount_check CHECK (amount > 0),
      CONSTRAINT finance_external_refund_settlements_currency_check CHECK (currency = 'EGP'),
      CONSTRAINT finance_external_refund_settlements_evidence_check CHECK (
        (outcome = 'FAILED'
          AND failure_reason IS NOT NULL
          AND transferred_at IS NULL
          AND transfer_reference_hash IS NULL
          AND sending_account_hash IS NULL
          AND encrypted_payload IS NULL
          AND attested_by IS NULL
          AND attested_at IS NULL)
        OR
        (outcome = 'COMPLETED'
          AND failure_reason IS NULL
          AND transferred_at IS NOT NULL
          AND transfer_reference_hash IS NOT NULL
          AND sending_account_hash IS NOT NULL
          AND transfer_reference_masked IS NOT NULL
          AND recipient_identifier_masked IS NOT NULL
          AND sending_account_masked IS NOT NULL
          AND encrypted_payload IS NOT NULL
          AND encryption_iv IS NOT NULL
          AND encryption_auth_tag IS NOT NULL
          AND encryption_key_version IS NOT NULL
          AND attested_by IS NOT NULL
          AND attested_at IS NOT NULL)
      )
    );
    CREATE UNIQUE INDEX finance_external_refund_completed_request_unique
      ON finance_external_refund_settlements (clinic_id, request_id)
      WHERE outcome = 'COMPLETED';
    CREATE UNIQUE INDEX finance_external_refund_provider_reference_unique
      ON finance_external_refund_settlements
        (clinic_id, provider, sending_account_hash, transfer_reference_hash)
      WHERE outcome = 'COMPLETED';
    CREATE INDEX finance_external_refund_settlements_request_idx
      ON finance_external_refund_settlements (clinic_id, request_id, created_at, id);
    CREATE TRIGGER finance_external_refund_settlements_immutable
      BEFORE UPDATE OR DELETE ON finance_external_refund_settlements
      FOR EACH ROW EXECUTE FUNCTION finance_prevent_allocation_mutation();

    CREATE TABLE finance_external_refund_reconciliations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      branch_id uuid NOT NULL,
      request_id uuid NOT NULL,
      settlement_id uuid NOT NULL,
      outcome varchar(20) NOT NULL,
      statement_reference_hash char(64) NOT NULL,
      statement_reference_masked varchar(40) NOT NULL,
      encrypted_payload text NOT NULL,
      encryption_iv varchar(32) NOT NULL,
      encryption_auth_tag varchar(32) NOT NULL,
      encryption_key_version smallint NOT NULL,
      note text,
      reconciled_by uuid NOT NULL,
      reconciled_at timestamptz NOT NULL,
      idempotency_key varchar(160) NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT finance_external_refund_reconciliations_clinic_fk
        FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE RESTRICT,
      CONSTRAINT finance_external_refund_reconciliations_branch_fk
        FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT finance_external_refund_reconciliations_request_fk
        FOREIGN KEY (clinic_id, request_id) REFERENCES finance_approval_requests(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT finance_external_refund_reconciliations_settlement_fk
        FOREIGN KEY (clinic_id, settlement_id) REFERENCES finance_external_refund_settlements(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT finance_external_refund_reconciliations_actor_fk
        FOREIGN KEY (clinic_id, reconciled_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT finance_external_refund_reconciliations_idempotency_unique UNIQUE (clinic_id, idempotency_key),
      CONSTRAINT finance_external_refund_reconciliations_outcome_check CHECK (outcome IN ('MATCHED','DISCREPANCY'))
    );
    CREATE INDEX finance_external_refund_reconciliations_settlement_idx
      ON finance_external_refund_reconciliations (clinic_id, settlement_id, created_at, id);
    CREATE TRIGGER finance_external_refund_reconciliations_immutable
      BEFORE UPDATE OR DELETE ON finance_external_refund_reconciliations
      FOR EACH ROW EXECUTE FUNCTION finance_prevent_allocation_mutation();

    ALTER TABLE refunds ADD COLUMN external_settlement_id uuid;
    ALTER TABLE refunds
      ADD CONSTRAINT refunds_external_settlement_fk
        FOREIGN KEY (clinic_id, external_settlement_id)
        REFERENCES finance_external_refund_settlements(clinic_id, id) ON DELETE RESTRICT,
      ADD CONSTRAINT refunds_external_settlement_unique UNIQUE (external_settlement_id),
      ADD CONSTRAINT refunds_instapay_evidence_required
        CHECK (method <> 'INSTAPAY' OR external_settlement_id IS NOT NULL) NOT VALID;

    ALTER TABLE patient_credit_refunds ADD COLUMN external_settlement_id uuid;
    ALTER TABLE patient_credit_refunds
      ADD CONSTRAINT patient_credit_refunds_external_settlement_fk
        FOREIGN KEY (clinic_id, external_settlement_id)
        REFERENCES finance_external_refund_settlements(clinic_id, id) ON DELETE RESTRICT,
      ADD CONSTRAINT patient_credit_refunds_external_settlement_unique UNIQUE (external_settlement_id),
      ADD CONSTRAINT patient_credit_refunds_instapay_evidence_required
        CHECK (method <> 'INSTAPAY' OR external_settlement_id IS NOT NULL) NOT VALID;

    CREATE OR REPLACE FUNCTION finance_validate_external_refund_posting()
    RETURNS trigger AS $$
    DECLARE
      linked_request finance_approval_requests%ROWTYPE;
      latest_reconciliation_outcome varchar(20);
    BEGIN
      IF NEW.method <> 'INSTAPAY' THEN
        IF NEW.external_settlement_id IS NOT NULL THEN
          RAISE EXCEPTION 'External refund settlement is only valid for INSTAPAY payouts';
        END IF;
        RETURN NEW;
      END IF;

      SELECT request.* INTO linked_request
      FROM finance_external_refund_settlements settlement
      JOIN finance_approval_requests request
        ON request.clinic_id = settlement.clinic_id
       AND request.id = settlement.request_id
      WHERE settlement.clinic_id = NEW.clinic_id
        AND settlement.id = NEW.external_settlement_id
        AND settlement.branch_id = NEW.branch_id
        AND settlement.outcome = 'COMPLETED'
        AND settlement.currency = 'EGP'
        AND settlement.amount = NEW.amount
        AND request.branch_id = NEW.branch_id
        AND request.patient_id = NEW.patient_id
        AND request.payment_method = 'INSTAPAY'
        AND request.status = 'READY_TO_EXECUTE'
        AND (
          (TG_TABLE_NAME = 'refunds'
            AND request.request_type = 'PAYMENT_REFUND'
            AND request.source_payment_id = (to_jsonb(NEW)->>'payment_id')::uuid)
          OR
          (TG_TABLE_NAME = 'patient_credit_refunds'
            AND request.request_type = 'CREDIT_REFUND'
            AND request.source_credit_id = (to_jsonb(NEW)->>'credit_id')::uuid)
        );

      IF NOT FOUND THEN
        RAISE EXCEPTION 'INSTAPAY refund settlement does not match the approved source request';
      END IF;

      SELECT reconciliation.outcome INTO latest_reconciliation_outcome
      FROM finance_external_refund_reconciliations reconciliation
      WHERE reconciliation.clinic_id = NEW.clinic_id
        AND reconciliation.settlement_id = NEW.external_settlement_id
      ORDER BY reconciliation.created_at DESC, reconciliation.id DESC
      LIMIT 1;

      IF latest_reconciliation_outcome IS DISTINCT FROM 'MATCHED' THEN
        RAISE EXCEPTION 'INSTAPAY refund settlement is not reconciled';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;

    CREATE TRIGGER refunds_external_settlement_guard
      BEFORE INSERT OR UPDATE ON refunds
      FOR EACH ROW EXECUTE FUNCTION finance_validate_external_refund_posting();
    CREATE TRIGGER patient_credit_refunds_external_settlement_guard
      BEFORE INSERT OR UPDATE ON patient_credit_refunds
      FOR EACH ROW EXECUTE FUNCTION finance_validate_external_refund_posting();
  `);
};

exports.down = async function down() {
  throw new Error("External refund settlement evidence is immutable financial history and cannot be rolled back safely");
};
