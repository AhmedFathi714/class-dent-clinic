/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    ALTER TABLE visits
      ADD COLUMN completion_type varchar(20),
      ADD COLUMN interruption_reason text,
      ADD COLUMN interrupted_at timestamptz,
      ADD COLUMN interrupted_by uuid;

    -- Preserve the original clinical lifecycle timestamp while classifying historical
    -- completed rows. The regular trigger is re-enabled immediately after the backfill.
    ALTER TABLE visits DISABLE TRIGGER visits_set_updated_at;
    UPDATE visits
      SET completion_type = 'NORMAL'
      WHERE status = 'COMPLETED' AND completion_type IS NULL;
    ALTER TABLE visits ENABLE TRIGGER visits_set_updated_at;

    ALTER TABLE visits
      ADD CONSTRAINT visits_interrupted_by_fk
        FOREIGN KEY (clinic_id, interrupted_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      ADD CONSTRAINT visits_completion_type_check
        CHECK (completion_type IS NULL OR completion_type IN ('NORMAL','INTERRUPTED')),
      ADD CONSTRAINT visits_completion_type_shape_check CHECK (
        (status = 'DRAFT' AND completion_type IS NULL AND interruption_reason IS NULL AND interrupted_at IS NULL AND interrupted_by IS NULL)
        OR
        (status = 'COMPLETED' AND completion_type = 'NORMAL' AND interruption_reason IS NULL AND interrupted_at IS NULL AND interrupted_by IS NULL)
        OR
        (status = 'COMPLETED' AND completion_type = 'INTERRUPTED' AND nullif(btrim(interruption_reason), '') IS NOT NULL AND interrupted_at IS NOT NULL AND interrupted_by IS NOT NULL)
      );

    CREATE TABLE appointment_outcome_corrections (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      appointment_id uuid NOT NULL,
      original_outcome varchar(20) NOT NULL,
      reason text NOT NULL,
      corrected_by uuid NOT NULL,
      corrected_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT appointment_outcome_corrections_appointment_fk
        FOREIGN KEY (clinic_id, appointment_id) REFERENCES appointments(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT appointment_outcome_corrections_actor_fk
        FOREIGN KEY (clinic_id, corrected_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT appointment_outcome_corrections_outcome_check CHECK (original_outcome IN ('CANCELLED','NO_SHOW')),
      CONSTRAINT appointment_outcome_corrections_reason_check CHECK (nullif(btrim(reason), '') IS NOT NULL),
      CONSTRAINT appointment_outcome_corrections_once_unique UNIQUE (appointment_id)
    );
    CREATE INDEX appointment_outcome_corrections_reporting_idx
      ON appointment_outcome_corrections (clinic_id, corrected_at DESC, id DESC);

    ALTER TABLE cash_movements ADD COLUMN reference_number varchar(40);
    UPDATE cash_movements SET reference_number = 'CSH-' || upper(substr(replace(id::text, '-', ''), 1, 12));
    ALTER TABLE cash_movements ALTER COLUMN reference_number SET NOT NULL;
    ALTER TABLE cash_movements ADD CONSTRAINT cash_movements_reference_unique UNIQUE (clinic_id, reference_number);

    ALTER TABLE finance_reference_counters DROP CONSTRAINT finance_reference_counters_type_check;
    ALTER TABLE finance_reference_counters ADD CONSTRAINT finance_reference_counters_type_check
      CHECK (transaction_type IN ('PAY','RFD','REV','ADJ','EXP','CRD','CAP','CRF','CSH'));

    ALTER TABLE employee_compensation_adjustments
      DROP CONSTRAINT employee_compensation_adjustments_adjustment_type_check;
    ALTER TABLE employee_compensation_adjustments
      ADD CONSTRAINT employee_compensation_adjustments_adjustment_type_check
      CHECK (adjustment_type IN (
        'BONUS','DEDUCTION','ADVANCE','ADVANCE_RECOVERY','OVERTIME_ADJUSTMENT','SALARY_PAYMENT','MANUAL_ADJUSTMENT',
        'OVERTIME_MANUAL','REIMBURSEMENT','OTHER'
      ));

    ALTER TABLE appointment_history DROP CONSTRAINT appointment_history_event_check;
    ALTER TABLE appointment_history ADD CONSTRAINT appointment_history_event_check
      CHECK (event_type IN ('CREATED','RESCHEDULED','CANCELLED','NO_SHOW','CHECKED_IN','WAITING','LEFT_BEFORE_SEEN','VISIT_STARTED','VISIT_COMPLETED','VISIT_INTERRUPTED','OUTCOME_CORRECTED','CHECKOUT_COMPLETED'));
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  const [{ count: interrupted }] = await knex('visits').where({ completion_type: 'INTERRUPTED' }).count('* as count');
  const [{ count: corrections }] = await knex('appointment_outcome_corrections').count('* as count');
  const [{ count: advanceRecoveries }] = await knex('employee_compensation_adjustments').where({ adjustment_type: 'ADVANCE_RECOVERY' }).count('* as count');
  if (Number(interrupted) > 0 || Number(corrections) > 0 || Number(advanceRecoveries) > 0) throw new Error('Cannot remove finalized clinical outcomes, appointment corrections, or advance recoveries');
  await knex.raw(`
    ALTER TABLE employee_compensation_adjustments
      DROP CONSTRAINT employee_compensation_adjustments_adjustment_type_check;
    ALTER TABLE employee_compensation_adjustments
      ADD CONSTRAINT employee_compensation_adjustments_adjustment_type_check
      CHECK (adjustment_type IN (
        'BONUS','DEDUCTION','ADVANCE','OVERTIME_ADJUSTMENT','SALARY_PAYMENT','MANUAL_ADJUSTMENT',
        'OVERTIME_MANUAL','REIMBURSEMENT','OTHER'
      ));
    ALTER TABLE finance_reference_counters DROP CONSTRAINT finance_reference_counters_type_check;
    ALTER TABLE finance_reference_counters ADD CONSTRAINT finance_reference_counters_type_check
      CHECK (transaction_type IN ('PAY','RFD','REV','ADJ','EXP','CRD','CAP','CRF'));
    ALTER TABLE appointment_history DROP CONSTRAINT appointment_history_event_check;
    ALTER TABLE appointment_history ADD CONSTRAINT appointment_history_event_check
      CHECK (event_type IN ('CREATED','RESCHEDULED','CANCELLED','NO_SHOW','CHECKED_IN','WAITING','LEFT_BEFORE_SEEN','VISIT_STARTED','VISIT_COMPLETED','CHECKOUT_COMPLETED'));
    DROP TABLE appointment_outcome_corrections;
    ALTER TABLE cash_movements DROP CONSTRAINT cash_movements_reference_unique;
    ALTER TABLE cash_movements DROP COLUMN reference_number;
    ALTER TABLE visits
      DROP CONSTRAINT visits_completion_type_shape_check,
      DROP CONSTRAINT visits_completion_type_check,
      DROP CONSTRAINT visits_interrupted_by_fk,
      DROP COLUMN interrupted_by,
      DROP COLUMN interrupted_at,
      DROP COLUMN interruption_reason,
      DROP COLUMN completion_type;
  `);
};
