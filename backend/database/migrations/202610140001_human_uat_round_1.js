/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    ALTER TABLE clinics
      ADD COLUMN confirmation_lead_hours integer NOT NULL DEFAULT 24,
      ADD CONSTRAINT clinics_confirmation_lead_hours_check
        CHECK (confirmation_lead_hours BETWEEN 1 AND 168);

    ALTER TABLE contact_attempts ADD COLUMN next_retry_at timestamptz;

    ALTER TABLE payments ADD COLUMN external_reference varchar(180);
    CREATE INDEX payments_search_reference_idx
      ON payments (clinic_id, lower(reference_number));
    CREATE INDEX payments_search_external_reference_idx
      ON payments (clinic_id, lower(external_reference))
      WHERE external_reference IS NOT NULL;

    ALTER TABLE financial_adjustments ADD COLUMN reference_number varchar(40);
    ALTER TABLE financial_adjustments DISABLE TRIGGER financial_adjustments_immutable;
    ALTER TABLE financial_adjustments DISABLE TRIGGER adjustment_charge_balance_guard;
    UPDATE financial_adjustments
      SET reference_number = 'ADJ-' || upper(substr(replace(id::text, '-', ''), 1, 12));
    ALTER TABLE financial_adjustments ENABLE TRIGGER adjustment_charge_balance_guard;
    ALTER TABLE financial_adjustments ENABLE TRIGGER financial_adjustments_immutable;
    ALTER TABLE financial_adjustments ALTER COLUMN reference_number SET NOT NULL;
    ALTER TABLE financial_adjustments
      ADD CONSTRAINT financial_adjustments_reference_unique
      UNIQUE (clinic_id, reference_number);

    ALTER TABLE expenses ADD COLUMN reference_number varchar(40);
    UPDATE expenses
      SET reference_number = 'EXP-' || upper(substr(replace(id::text, '-', ''), 1, 12));
    ALTER TABLE expenses ALTER COLUMN reference_number SET NOT NULL;
    ALTER TABLE expenses
      ADD CONSTRAINT expenses_reference_unique UNIQUE (clinic_id, reference_number);

    CREATE TABLE finance_reference_counters (
      clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      transaction_type varchar(20) NOT NULL,
      last_value bigint NOT NULL DEFAULT 0,
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT finance_reference_counters_pk PRIMARY KEY (clinic_id, transaction_type),
      CONSTRAINT finance_reference_counters_type_check
        CHECK (transaction_type IN ('PAY','RFD','REV','ADJ','EXP')),
      CONSTRAINT finance_reference_counters_value_check CHECK (last_value >= 0)
    );

    INSERT INTO finance_reference_counters (clinic_id, transaction_type, last_value)
    SELECT clinic_id, transaction_type, COALESCE(max(sequence_value), 0)
    FROM (
      SELECT clinic_id, 'PAY'::varchar AS transaction_type,
        CASE WHEN reference_number ~ '^PAY-[0-9]+$' THEN substring(reference_number from '[0-9]+$')::bigint END AS sequence_value
      FROM payments
      UNION ALL
      SELECT clinic_id, 'RFD', CASE WHEN reference_number ~ '^RFD-[0-9]+$' THEN substring(reference_number from '[0-9]+$')::bigint END FROM refunds
      UNION ALL
      SELECT clinic_id, 'REV', CASE WHEN reference_number ~ '^REV-[0-9]+$' THEN substring(reference_number from '[0-9]+$')::bigint END FROM payment_reversals
      UNION ALL
      SELECT clinic_id, 'ADJ', CASE WHEN reference_number ~ '^ADJ-[0-9]+$' THEN substring(reference_number from '[0-9]+$')::bigint END FROM financial_adjustments
      UNION ALL
      SELECT clinic_id, 'EXP', CASE WHEN reference_number ~ '^EXP-[0-9]+$' THEN substring(reference_number from '[0-9]+$')::bigint END FROM expenses
    ) existing
    GROUP BY clinic_id, transaction_type;

    UPDATE branches
      SET is_active = false, updated_at = now()
      WHERE code LIKE 'FIN_UAT_%' AND name = 'FIN-UAT Branch' AND is_active = true;
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.raw(`
    DROP INDEX IF EXISTS payments_search_external_reference_idx;
    DROP INDEX IF EXISTS payments_search_reference_idx;
    DROP TABLE IF EXISTS finance_reference_counters;
    ALTER TABLE expenses DROP CONSTRAINT IF EXISTS expenses_reference_unique;
    ALTER TABLE expenses DROP COLUMN IF EXISTS reference_number;
    ALTER TABLE financial_adjustments DROP CONSTRAINT IF EXISTS financial_adjustments_reference_unique;
    ALTER TABLE financial_adjustments DROP COLUMN IF EXISTS reference_number;
    ALTER TABLE payments DROP COLUMN IF EXISTS external_reference;
    ALTER TABLE contact_attempts DROP COLUMN IF EXISTS next_retry_at;
    ALTER TABLE clinics DROP CONSTRAINT IF EXISTS clinics_confirmation_lead_hours_check;
    ALTER TABLE clinics DROP COLUMN IF EXISTS confirmation_lead_hours;
  `);
};
