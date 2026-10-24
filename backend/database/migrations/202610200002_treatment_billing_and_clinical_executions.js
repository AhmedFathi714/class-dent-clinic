/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    CREATE TABLE treatment_billing_units (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      branch_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      treatment_plan_item_id uuid NOT NULL,
      service_id uuid NOT NULL,
      restoration_mode varchar(30),
      restoration_material_code varchar(80),
      catalog_price_version_id uuid,
      prosthetic_unit_count integer,
      agreed_total numeric(12,2) NOT NULL,
      currency varchar(3) NOT NULL DEFAULT 'EGP',
      status varchar(20) NOT NULL DEFAULT 'ACTIVE',
      acceptance_method varchar(80) NOT NULL,
      acceptance_reference varchar(180),
      accepted_by uuid NOT NULL,
      accepted_at timestamptz NOT NULL,
      activation_idempotency_key varchar(160) NOT NULL,
      created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT treatment_billing_units_plan_item_fk FOREIGN KEY (clinic_id, treatment_plan_item_id) REFERENCES treatment_plan_items(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT treatment_billing_units_branch_fk FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT treatment_billing_units_patient_fk FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT treatment_billing_units_service_fk FOREIGN KEY (clinic_id, service_id) REFERENCES services(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT treatment_billing_units_accepted_by_fk FOREIGN KEY (clinic_id, accepted_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT treatment_billing_units_created_by_fk FOREIGN KEY (clinic_id, created_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT treatment_billing_units_clinic_id_unique UNIQUE (clinic_id, id),
      CONSTRAINT treatment_billing_units_plan_item_unique UNIQUE (treatment_plan_item_id),
      CONSTRAINT treatment_billing_units_activation_key_unique UNIQUE (clinic_id, activation_idempotency_key),
      CONSTRAINT treatment_billing_units_total_check CHECK (agreed_total > 0),
      CONSTRAINT treatment_billing_units_currency_check CHECK (currency = 'EGP'),
      CONSTRAINT treatment_billing_units_status_check CHECK (status IN ('ACTIVE','CANCELLED'))
      ,CONSTRAINT treatment_billing_units_restoration_shape_check CHECK (
        (restoration_mode IS NULL AND restoration_material_code IS NULL AND catalog_price_version_id IS NULL AND prosthetic_unit_count IS NULL)
        OR (restoration_mode IN ('SINGLE_CROWN','BRIDGE') AND restoration_material_code IS NOT NULL AND catalog_price_version_id IS NOT NULL
          AND ((restoration_mode = 'SINGLE_CROWN' AND prosthetic_unit_count = 1) OR (restoration_mode = 'BRIDGE' AND prosthetic_unit_count > 1)))
      )
    );
    CREATE INDEX treatment_billing_units_patient_idx ON treatment_billing_units (clinic_id, patient_id, created_at DESC);
    CREATE TRIGGER treatment_billing_units_set_updated_at BEFORE UPDATE ON treatment_billing_units FOR EACH ROW EXECUTE FUNCTION set_updated_at();

    CREATE TABLE treatment_payment_terms (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      billing_unit_id uuid NOT NULL,
      sequence smallint NOT NULL,
      label varchar(180) NOT NULL,
      amount numeric(12,2) NOT NULL,
      trigger_type varchar(40) NOT NULL,
      due_date date,
      status varchar(20) NOT NULL DEFAULT 'PLANNED',
      recognized_at timestamptz,
      recognized_by_visit_id uuid,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT treatment_payment_terms_unit_fk FOREIGN KEY (clinic_id, billing_unit_id) REFERENCES treatment_billing_units(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT treatment_payment_terms_visit_fk FOREIGN KEY (clinic_id, recognized_by_visit_id) REFERENCES visits(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT treatment_payment_terms_clinic_id_unique UNIQUE (clinic_id, id),
      CONSTRAINT treatment_payment_terms_sequence_unique UNIQUE (billing_unit_id, sequence),
      CONSTRAINT treatment_payment_terms_amount_check CHECK (amount > 0),
      CONSTRAINT treatment_payment_terms_sequence_check CHECK (sequence > 0),
      CONSTRAINT treatment_payment_terms_trigger_check CHECK (trigger_type IN ('UPFRONT','FIXED_DATE','PLAN_ITEM_COMPLETION')),
      CONSTRAINT treatment_payment_terms_due_date_check CHECK ((trigger_type = 'FIXED_DATE' AND due_date IS NOT NULL) OR (trigger_type <> 'FIXED_DATE' AND due_date IS NULL)),
      CONSTRAINT treatment_payment_terms_status_check CHECK (status IN ('PLANNED','DUE')),
      CONSTRAINT treatment_payment_terms_recognition_check CHECK ((status = 'PLANNED' AND recognized_at IS NULL) OR (status = 'DUE' AND recognized_at IS NOT NULL))
    );
    CREATE INDEX treatment_payment_terms_maturity_idx ON treatment_payment_terms (clinic_id, status, due_date) WHERE trigger_type = 'FIXED_DATE';

    ALTER TABLE visit_service_lines
      ADD COLUMN client_line_id uuid,
      ADD COLUMN treatment_plan_item_id uuid,
      ADD COLUMN execution_outcome varchar(20);
    ALTER TABLE visit_service_lines
      ADD CONSTRAINT visit_service_lines_plan_item_fk FOREIGN KEY (clinic_id, treatment_plan_item_id) REFERENCES treatment_plan_items(clinic_id, id) ON DELETE RESTRICT,
      ADD CONSTRAINT visit_service_lines_execution_shape_check CHECK ((treatment_plan_item_id IS NULL AND execution_outcome IS NULL) OR (treatment_plan_item_id IS NOT NULL AND execution_outcome IN ('PARTIAL','COMPLETE')));
    ALTER TABLE visit_service_lines DROP CONSTRAINT visit_service_lines_zero_reason_check;
    ALTER TABLE visit_service_lines ADD CONSTRAINT visit_service_lines_zero_reason_check
      CHECK (actual_charge > 0 OR treatment_plan_item_id IS NOT NULL OR nullif(btrim(zero_charge_reason), '') IS NOT NULL);
    ALTER TABLE visit_service_lines DROP CONSTRAINT visit_service_lines_exact_unique;
    CREATE UNIQUE INDEX visit_service_lines_client_identity_unique ON visit_service_lines (client_line_id) WHERE client_line_id IS NOT NULL;
    CREATE UNIQUE INDEX visit_service_lines_plan_item_visit_unique ON visit_service_lines (visit_id, treatment_plan_item_id) WHERE treatment_plan_item_id IS NOT NULL;

    CREATE TABLE clinical_executions (
      id uuid PRIMARY KEY,
      clinic_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      visit_id uuid NOT NULL,
      visit_service_line_id uuid NOT NULL,
      treatment_plan_item_id uuid NOT NULL,
      treatment_billing_unit_id uuid,
      plan_version integer NOT NULL,
      outcome varchar(20) NOT NULL,
      author_user_id uuid NOT NULL,
      performed_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT clinical_executions_patient_fk FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT clinical_executions_visit_fk FOREIGN KEY (clinic_id, visit_id) REFERENCES visits(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT clinical_executions_line_fk FOREIGN KEY (visit_service_line_id) REFERENCES visit_service_lines(id) ON DELETE RESTRICT,
      CONSTRAINT clinical_executions_plan_item_fk FOREIGN KEY (clinic_id, treatment_plan_item_id) REFERENCES treatment_plan_items(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT clinical_executions_billing_unit_fk FOREIGN KEY (clinic_id, treatment_billing_unit_id) REFERENCES treatment_billing_units(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT clinical_executions_author_fk FOREIGN KEY (clinic_id, author_user_id) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT clinical_executions_line_unique UNIQUE (visit_service_line_id),
      CONSTRAINT clinical_executions_plan_item_visit_unique UNIQUE (visit_id, treatment_plan_item_id),
      CONSTRAINT clinical_executions_plan_version_check CHECK (plan_version > 0),
      CONSTRAINT clinical_executions_outcome_check CHECK (outcome IN ('PARTIAL','COMPLETE'))
    );
    CREATE INDEX clinical_executions_plan_history_idx ON clinical_executions (clinic_id, treatment_plan_item_id, performed_at);

    ALTER TABLE charges ADD COLUMN treatment_payment_term_id uuid;
    ALTER TABLE charges ADD CONSTRAINT charges_treatment_payment_term_fk FOREIGN KEY (clinic_id, treatment_payment_term_id) REFERENCES treatment_payment_terms(clinic_id, id) ON DELETE RESTRICT;
    ALTER TABLE charges ADD CONSTRAINT charges_treatment_payment_term_unique UNIQUE (treatment_payment_term_id);
    ALTER TABLE charges DROP CONSTRAINT charges_source_check;
    ALTER TABLE charges DROP CONSTRAINT charges_source_shape_check;
    ALTER TABLE charges ADD CONSTRAINT charges_source_check CHECK (source IN ('PERFORMED_SERVICE','APPROVED_ADJUSTMENT','AGREEMENT_OBLIGATION','INITIAL_EXAMINATION','TREATMENT_PAYMENT_TERM'));
    ALTER TABLE charges ADD CONSTRAINT charges_source_shape_check CHECK (
      (source = 'PERFORMED_SERVICE' AND visit_id IS NOT NULL AND service_line_id IS NOT NULL AND doctor_id IS NOT NULL AND service_id IS NOT NULL AND agreement_obligation_id IS NULL AND initial_examination_id IS NULL AND treatment_payment_term_id IS NULL)
      OR (source = 'AGREEMENT_OBLIGATION' AND visit_id IS NULL AND service_line_id IS NULL AND doctor_id IS NULL AND service_id IS NULL AND agreement_obligation_id IS NOT NULL AND initial_examination_id IS NULL AND treatment_payment_term_id IS NULL)
      OR (source = 'INITIAL_EXAMINATION' AND visit_id IS NULL AND service_line_id IS NULL AND agreement_obligation_id IS NULL AND initial_examination_id IS NOT NULL AND treatment_payment_term_id IS NULL)
      OR (source = 'TREATMENT_PAYMENT_TERM' AND visit_id IS NULL AND service_line_id IS NULL AND doctor_id IS NOT NULL AND service_id IS NOT NULL AND agreement_obligation_id IS NULL AND initial_examination_id IS NULL AND treatment_payment_term_id IS NOT NULL)
      OR (source = 'APPROVED_ADJUSTMENT' AND treatment_payment_term_id IS NULL)
    );
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.raw(`
    ALTER TABLE charges DROP CONSTRAINT IF EXISTS charges_source_shape_check;
    ALTER TABLE charges DROP CONSTRAINT IF EXISTS charges_source_check;
    ALTER TABLE charges ADD CONSTRAINT charges_source_check CHECK (source IN ('PERFORMED_SERVICE','APPROVED_ADJUSTMENT','AGREEMENT_OBLIGATION','INITIAL_EXAMINATION'));
    ALTER TABLE charges ADD CONSTRAINT charges_source_shape_check CHECK (
      (source = 'PERFORMED_SERVICE' AND visit_id IS NOT NULL AND service_line_id IS NOT NULL AND doctor_id IS NOT NULL AND service_id IS NOT NULL AND agreement_obligation_id IS NULL AND initial_examination_id IS NULL)
      OR (source = 'AGREEMENT_OBLIGATION' AND visit_id IS NULL AND service_line_id IS NULL AND doctor_id IS NULL AND service_id IS NULL AND agreement_obligation_id IS NOT NULL AND initial_examination_id IS NULL)
      OR (source = 'INITIAL_EXAMINATION' AND visit_id IS NULL AND service_line_id IS NULL AND agreement_obligation_id IS NULL AND initial_examination_id IS NOT NULL)
      OR source = 'APPROVED_ADJUSTMENT'
    );
    ALTER TABLE charges DROP CONSTRAINT IF EXISTS charges_treatment_payment_term_unique;
    ALTER TABLE charges DROP CONSTRAINT IF EXISTS charges_treatment_payment_term_fk;
    ALTER TABLE charges DROP COLUMN IF EXISTS treatment_payment_term_id;
    DROP TABLE clinical_executions;
    DROP INDEX IF EXISTS visit_service_lines_plan_item_visit_unique;
    DROP INDEX IF EXISTS visit_service_lines_client_identity_unique;
    ALTER TABLE visit_service_lines DROP CONSTRAINT IF EXISTS visit_service_lines_zero_reason_check;
    ALTER TABLE visit_service_lines DROP CONSTRAINT IF EXISTS visit_service_lines_execution_shape_check;
    ALTER TABLE visit_service_lines DROP CONSTRAINT IF EXISTS visit_service_lines_plan_item_fk;
    ALTER TABLE visit_service_lines DROP COLUMN IF EXISTS execution_outcome;
    ALTER TABLE visit_service_lines DROP COLUMN IF EXISTS treatment_plan_item_id;
    ALTER TABLE visit_service_lines DROP COLUMN IF EXISTS client_line_id;
    ALTER TABLE visit_service_lines ADD CONSTRAINT visit_service_lines_zero_reason_check
      CHECK (actual_charge > 0 OR nullif(btrim(zero_charge_reason), '') IS NOT NULL) NOT VALID;
    ALTER TABLE visit_service_lines ADD CONSTRAINT visit_service_lines_exact_unique UNIQUE (visit_id, service_id);
    DROP TABLE treatment_payment_terms;
    DROP TABLE treatment_billing_units;
  `);
};
