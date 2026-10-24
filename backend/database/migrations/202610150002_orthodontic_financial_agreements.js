/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    CREATE TABLE orthodontic_financial_agreements (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      branch_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      orthodontic_case_id uuid NOT NULL,
      responsible_doctor_id uuid NOT NULL,
      agreement_number varchar(40) NOT NULL,
      status varchar(20) NOT NULL DEFAULT 'DRAFT',
      current_version integer NOT NULL DEFAULT 1,
      activation_idempotency_key varchar(120),
      created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT orthodontic_agreements_patient_fk FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_agreements_branch_fk FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_agreements_case_fk FOREIGN KEY (clinic_id, orthodontic_case_id) REFERENCES orthodontic_cases(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_agreements_doctor_fk FOREIGN KEY (clinic_id, responsible_doctor_id) REFERENCES doctor_profiles(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_agreements_actor_fk FOREIGN KEY (clinic_id, created_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_agreements_clinic_id_unique UNIQUE (clinic_id, id),
      CONSTRAINT orthodontic_agreements_reference_unique UNIQUE (clinic_id, agreement_number),
      CONSTRAINT orthodontic_agreements_activation_key_unique UNIQUE (clinic_id, activation_idempotency_key),
      CONSTRAINT orthodontic_agreements_status_check CHECK (status IN ('DRAFT','REVIEW','ACTIVE','SUPERSEDED','DISPUTED')),
      CONSTRAINT orthodontic_agreements_version_check CHECK (current_version > 0)
    );
    CREATE UNIQUE INDEX orthodontic_agreements_one_current_case_idx ON orthodontic_financial_agreements (clinic_id, orthodontic_case_id) WHERE status IN ('DRAFT','REVIEW','ACTIVE');
    CREATE INDEX orthodontic_agreements_patient_history_idx ON orthodontic_financial_agreements (clinic_id, patient_id, created_at DESC);
    CREATE TRIGGER orthodontic_agreements_set_updated_at BEFORE UPDATE ON orthodontic_financial_agreements FOR EACH ROW EXECUTE FUNCTION set_updated_at();

    CREATE TABLE orthodontic_agreement_versions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      agreement_id uuid NOT NULL,
      version integer NOT NULL,
      status varchar(20) NOT NULL DEFAULT 'DRAFT',
      currency varchar(3) NOT NULL DEFAULT 'EGP',
      estimated_duration_months smallint,
      pricing_method varchar(30) NOT NULL,
      agreed_total numeric(12,2) NOT NULL,
      down_payment_amount numeric(12,2) NOT NULL,
      down_payment_due_date date,
      down_payment_percentage numeric(5,2),
      first_installment_date date,
      monthly_installment_count smallint NOT NULL,
      monthly_installment_amount numeric(12,2),
      monthly_anchor_day smallint,
      final_payment_amount numeric(12,2) NOT NULL DEFAULT 0,
      final_due_type varchar(20) NOT NULL DEFAULT 'NONE',
      final_due_date date,
      final_milestone_code varchar(80),
      administrative_notes text,
      submitted_for_review_by uuid,
      submitted_for_review_at timestamptz,
      acceptance_method varchar(80),
      acceptance_reference varchar(180),
      acceptance_recorded_by uuid,
      accepted_at timestamptz,
      approved_by uuid,
      approved_at timestamptz,
      activated_at timestamptz,
      created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT orthodontic_agreement_versions_agreement_fk FOREIGN KEY (clinic_id, agreement_id) REFERENCES orthodontic_financial_agreements(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_agreement_versions_creator_fk FOREIGN KEY (clinic_id, created_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_agreement_versions_submitter_fk FOREIGN KEY (clinic_id, submitted_for_review_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_agreement_versions_acceptor_fk FOREIGN KEY (clinic_id, acceptance_recorded_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_agreement_versions_approver_fk FOREIGN KEY (clinic_id, approved_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_agreement_versions_identity_unique UNIQUE (clinic_id, id),
      CONSTRAINT orthodontic_agreement_versions_number_unique UNIQUE (agreement_id, version),
      CONSTRAINT orthodontic_agreement_versions_status_check CHECK (status IN ('DRAFT','REVIEW','ACTIVE','SUPERSEDED')),
      CONSTRAINT orthodontic_agreement_versions_currency_check CHECK (currency = 'EGP'),
      CONSTRAINT orthodontic_agreement_versions_pricing_check CHECK (pricing_method IN ('FIXED_MONTHLY','AGREED_TOTAL')),
      CONSTRAINT orthodontic_agreement_versions_amounts_check CHECK (agreed_total > 0 AND down_payment_amount >= 0 AND final_payment_amount >= 0 AND down_payment_amount + final_payment_amount <= agreed_total),
      CONSTRAINT orthodontic_agreement_versions_count_check CHECK (monthly_installment_count >= 0),
      CONSTRAINT orthodontic_agreement_versions_duration_check CHECK (estimated_duration_months IS NULL OR estimated_duration_months BETWEEN 1 AND 120),
      CONSTRAINT orthodontic_agreement_versions_anchor_check CHECK (monthly_anchor_day IS NULL OR monthly_anchor_day BETWEEN 1 AND 31),
      CONSTRAINT orthodontic_agreement_versions_final_due_check CHECK ((final_payment_amount = 0 AND final_due_type = 'NONE' AND final_due_date IS NULL AND final_milestone_code IS NULL) OR (final_payment_amount > 0 AND final_due_type = 'FIXED_DATE' AND final_due_date IS NOT NULL AND final_milestone_code IS NULL) OR (final_payment_amount > 0 AND final_due_type = 'MILESTONE' AND final_due_date IS NULL AND final_milestone_code IS NOT NULL)),
      CONSTRAINT orthodontic_agreement_versions_acceptance_check CHECK ((acceptance_recorded_by IS NULL AND accepted_at IS NULL AND acceptance_method IS NULL) OR (acceptance_recorded_by IS NOT NULL AND accepted_at IS NOT NULL AND acceptance_method IS NOT NULL)),
      CONSTRAINT orthodontic_agreement_versions_approval_check CHECK ((approved_by IS NULL AND approved_at IS NULL) OR (approved_by IS NOT NULL AND approved_at IS NOT NULL))
    );
    CREATE INDEX orthodontic_agreement_versions_history_idx ON orthodontic_agreement_versions (clinic_id, agreement_id, version DESC);

    CREATE TABLE orthodontic_agreement_scope_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      agreement_version_id uuid NOT NULL,
      service_id uuid,
      description varchar(240) NOT NULL,
      billing_relationship varchar(40) NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT orthodontic_agreement_scope_version_fk FOREIGN KEY (clinic_id, agreement_version_id) REFERENCES orthodontic_agreement_versions(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_agreement_scope_service_fk FOREIGN KEY (clinic_id, service_id) REFERENCES services(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_agreement_scope_relationship_check CHECK (billing_relationship IN ('INCLUDED_IN_AGREEMENT','SEPARATE_BILLABLE_SERVICE')),
      CONSTRAINT orthodontic_agreement_scope_description_check CHECK (length(btrim(description)) > 0)
    );
    CREATE UNIQUE INDEX orthodontic_agreement_scope_service_unique_idx ON orthodontic_agreement_scope_items (agreement_version_id, service_id) WHERE service_id IS NOT NULL;

    CREATE TABLE orthodontic_agreement_covered_services (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      agreement_version_id uuid NOT NULL,
      orthodontic_case_id uuid NOT NULL,
      visit_service_line_id uuid NOT NULL,
      linked_by uuid NOT NULL,
      linked_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT orthodontic_covered_services_version_fk FOREIGN KEY (clinic_id, agreement_version_id) REFERENCES orthodontic_agreement_versions(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_covered_services_case_fk FOREIGN KEY (clinic_id, orthodontic_case_id) REFERENCES orthodontic_cases(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_covered_services_line_fk FOREIGN KEY (visit_service_line_id) REFERENCES visit_service_lines(id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_covered_services_actor_fk FOREIGN KEY (clinic_id, linked_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_covered_services_line_unique UNIQUE (visit_service_line_id)
    );

    CREATE TABLE orthodontic_agreement_obligations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      branch_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      agreement_id uuid NOT NULL,
      agreement_version_id uuid NOT NULL,
      obligation_type varchar(30) NOT NULL,
      sequence integer NOT NULL,
      label varchar(160) NOT NULL,
      amount numeric(12,2) NOT NULL,
      due_type varchar(20) NOT NULL,
      due_date date,
      milestone_code varchar(80),
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT orthodontic_obligations_branch_fk FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_obligations_patient_fk FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_obligations_agreement_fk FOREIGN KEY (clinic_id, agreement_id) REFERENCES orthodontic_financial_agreements(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_obligations_version_fk FOREIGN KEY (clinic_id, agreement_version_id) REFERENCES orthodontic_agreement_versions(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_obligations_clinic_id_unique UNIQUE (clinic_id, id),
      CONSTRAINT orthodontic_obligations_sequence_unique UNIQUE (agreement_version_id, sequence),
      CONSTRAINT orthodontic_obligations_type_check CHECK (obligation_type IN ('DOWN_PAYMENT','MONTHLY_INSTALLMENT','FINAL_PAYMENT')),
      CONSTRAINT orthodontic_obligations_amount_check CHECK (amount > 0),
      CONSTRAINT orthodontic_obligations_due_check CHECK ((due_type = 'DATE' AND due_date IS NOT NULL AND milestone_code IS NULL) OR (due_type = 'MILESTONE' AND due_date IS NULL AND milestone_code IS NOT NULL))
    );
    CREATE INDEX orthodontic_obligations_patient_due_idx ON orthodontic_agreement_obligations (clinic_id, patient_id, due_date, sequence);

    CREATE TABLE orthodontic_due_date_amendments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      obligation_id uuid NOT NULL,
      original_due_date date NOT NULL,
      proposed_due_date date NOT NULL,
      reason text NOT NULL,
      status varchar(20) NOT NULL DEFAULT 'PENDING',
      requested_by uuid NOT NULL,
      requested_at timestamptz NOT NULL DEFAULT now(),
      reviewed_by uuid,
      reviewed_at timestamptz,
      reviewer_note text,
      idempotency_key varchar(120) NOT NULL,
      CONSTRAINT orthodontic_due_amendments_obligation_fk FOREIGN KEY (clinic_id, obligation_id) REFERENCES orthodontic_agreement_obligations(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_due_amendments_requester_fk FOREIGN KEY (clinic_id, requested_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_due_amendments_reviewer_fk FOREIGN KEY (clinic_id, reviewed_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_due_amendments_idempotency_unique UNIQUE (clinic_id, idempotency_key),
      CONSTRAINT orthodontic_due_amendments_status_check CHECK (status IN ('PENDING','APPROVED','REJECTED')),
      CONSTRAINT orthodontic_due_amendments_review_check CHECK ((status = 'PENDING' AND reviewed_by IS NULL AND reviewed_at IS NULL) OR (status IN ('APPROVED','REJECTED') AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)),
      CONSTRAINT orthodontic_due_amendments_date_change_check CHECK (proposed_due_date <> original_due_date)
    );
    CREATE UNIQUE INDEX orthodontic_due_amendments_one_pending_idx ON orthodontic_due_date_amendments (clinic_id, obligation_id) WHERE status = 'PENDING';

    CREATE TABLE orthodontic_agreement_reference_counters (
      clinic_id uuid PRIMARY KEY REFERENCES clinics(id) ON DELETE RESTRICT,
      last_value bigint NOT NULL DEFAULT 0 CHECK (last_value >= 0)
    );

    ALTER TABLE charges ALTER COLUMN visit_id DROP NOT NULL;
    ALTER TABLE charges ALTER COLUMN service_line_id DROP NOT NULL;
    ALTER TABLE charges ALTER COLUMN doctor_id DROP NOT NULL;
    ALTER TABLE charges ALTER COLUMN service_id DROP NOT NULL;
    ALTER TABLE charges ADD COLUMN agreement_obligation_id uuid;
    ALTER TABLE charges DROP CONSTRAINT charges_source_check;
    ALTER TABLE charges ADD CONSTRAINT charges_agreement_obligation_fk FOREIGN KEY (clinic_id, agreement_obligation_id) REFERENCES orthodontic_agreement_obligations(clinic_id, id) ON DELETE RESTRICT;
    ALTER TABLE charges ADD CONSTRAINT charges_agreement_obligation_unique UNIQUE (agreement_obligation_id);
    ALTER TABLE charges ADD CONSTRAINT charges_source_check CHECK (source IN ('PERFORMED_SERVICE','APPROVED_ADJUSTMENT','AGREEMENT_OBLIGATION'));
    ALTER TABLE charges ADD CONSTRAINT charges_source_shape_check CHECK (
      (source = 'PERFORMED_SERVICE' AND visit_id IS NOT NULL AND service_line_id IS NOT NULL AND doctor_id IS NOT NULL AND service_id IS NOT NULL AND agreement_obligation_id IS NULL)
      OR (source = 'AGREEMENT_OBLIGATION' AND visit_id IS NULL AND service_line_id IS NULL AND doctor_id IS NULL AND service_id IS NULL AND agreement_obligation_id IS NOT NULL)
      OR source = 'APPROVED_ADJUSTMENT'
    );

    CREATE FUNCTION orthodontic_assert_active_schedule() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE payload jsonb; target_version uuid; version_status varchar(20); expected_total numeric(12,2); schedule_total numeric(12,2); missing_charge integer;
    BEGIN
      payload := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
      target_version := CASE WHEN TG_TABLE_NAME = 'orthodontic_agreement_versions' THEN (payload ->> 'id')::uuid ELSE (payload ->> 'agreement_version_id')::uuid END;
      SELECT status, agreed_total INTO version_status, expected_total FROM orthodontic_agreement_versions WHERE id = target_version;
      IF version_status = 'ACTIVE' THEN
        SELECT COALESCE(SUM(amount), 0) INTO schedule_total FROM orthodontic_agreement_obligations WHERE agreement_version_id = target_version;
        IF schedule_total <> expected_total THEN RAISE EXCEPTION 'active agreement schedule must equal agreed total' USING ERRCODE = '23514'; END IF;
        SELECT COUNT(*) INTO missing_charge FROM orthodontic_agreement_obligations obligation LEFT JOIN charges charge ON charge.agreement_obligation_id = obligation.id WHERE obligation.agreement_version_id = target_version AND (charge.id IS NULL OR charge.amount <> obligation.amount OR charge.source <> 'AGREEMENT_OBLIGATION');
        IF missing_charge <> 0 THEN RAISE EXCEPTION 'every active agreement obligation must have one matching charge' USING ERRCODE = '23514'; END IF;
      END IF;
      RETURN NULL;
    END $$;
    CREATE CONSTRAINT TRIGGER orthodontic_schedule_version_guard AFTER INSERT OR UPDATE ON orthodontic_agreement_versions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION orthodontic_assert_active_schedule();
    CREATE CONSTRAINT TRIGGER orthodontic_schedule_obligation_guard AFTER INSERT OR UPDATE OR DELETE ON orthodontic_agreement_obligations DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION orthodontic_assert_active_schedule();

    CREATE FUNCTION orthodontic_prevent_financial_history_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'orthodontic financial history is append-only' USING ERRCODE = '23514'; END $$;
    CREATE TRIGGER orthodontic_obligations_immutable BEFORE UPDATE OR DELETE ON orthodontic_agreement_obligations FOR EACH ROW EXECUTE FUNCTION orthodontic_prevent_financial_history_mutation();
    CREATE TRIGGER orthodontic_covered_services_immutable BEFORE UPDATE OR DELETE ON orthodontic_agreement_covered_services FOR EACH ROW EXECUTE FUNCTION orthodontic_prevent_financial_history_mutation();
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  const active = await knex('orthodontic_financial_agreements').where({ status: 'ACTIVE' }).count({ count: '*' }).first();
  if (Number(active?.count ?? 0) > 0) throw new Error('Cannot roll back orthodontic agreements after activation');
  await knex.raw(`
    DROP TRIGGER IF EXISTS orthodontic_covered_services_immutable ON orthodontic_agreement_covered_services;
    DROP TRIGGER IF EXISTS orthodontic_obligations_immutable ON orthodontic_agreement_obligations;
    DROP TRIGGER IF EXISTS orthodontic_schedule_obligation_guard ON orthodontic_agreement_obligations;
    DROP TRIGGER IF EXISTS orthodontic_schedule_version_guard ON orthodontic_agreement_versions;
    DROP FUNCTION IF EXISTS orthodontic_prevent_financial_history_mutation();
    DROP FUNCTION IF EXISTS orthodontic_assert_active_schedule();
    ALTER TABLE charges DROP CONSTRAINT IF EXISTS charges_source_shape_check;
    ALTER TABLE charges DROP CONSTRAINT IF EXISTS charges_source_check;
    ALTER TABLE charges ADD CONSTRAINT charges_source_check CHECK (source IN ('PERFORMED_SERVICE','APPROVED_ADJUSTMENT'));
    ALTER TABLE charges DROP CONSTRAINT IF EXISTS charges_agreement_obligation_unique;
    ALTER TABLE charges DROP CONSTRAINT IF EXISTS charges_agreement_obligation_fk;
    ALTER TABLE charges DROP COLUMN IF EXISTS agreement_obligation_id;
    ALTER TABLE charges ALTER COLUMN service_id SET NOT NULL;
    ALTER TABLE charges ALTER COLUMN doctor_id SET NOT NULL;
    ALTER TABLE charges ALTER COLUMN service_line_id SET NOT NULL;
    ALTER TABLE charges ALTER COLUMN visit_id SET NOT NULL;
    DROP TABLE orthodontic_agreement_reference_counters;
    DROP TABLE orthodontic_due_date_amendments;
    DROP TABLE orthodontic_agreement_covered_services;
    DROP TABLE orthodontic_agreement_scope_items;
    DROP TABLE orthodontic_agreement_obligations;
    DROP TABLE orthodontic_agreement_versions;
    DROP TABLE orthodontic_financial_agreements;
  `);
};
