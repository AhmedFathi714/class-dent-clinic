/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    CREATE OR REPLACE FUNCTION orthodontic_assert_active_schedule() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE payload jsonb; target_version uuid; version_status varchar(20); expected_total numeric(12,2); schedule_total numeric(12,2); missing_charge integer;
    BEGIN
      payload := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
      target_version := CASE WHEN TG_TABLE_NAME = 'orthodontic_agreement_versions' THEN (payload ->> 'id')::uuid ELSE (payload ->> 'agreement_version_id')::uuid END;
      SELECT status, agreed_total INTO version_status, expected_total FROM orthodontic_agreement_versions WHERE id = target_version;
      IF version_status = 'ACTIVE' THEN
        SELECT COALESCE(SUM(amount), 0) INTO schedule_total FROM orthodontic_agreement_obligations WHERE agreement_version_id = target_version;
        IF schedule_total <> expected_total THEN RAISE EXCEPTION 'active agreement schedule must equal agreed total' USING ERRCODE = '23514'; END IF;
        SELECT COUNT(*) INTO missing_charge
        FROM orthodontic_agreement_obligations obligation
        LEFT JOIN charges charge ON charge.agreement_obligation_id = obligation.id
        WHERE obligation.agreement_version_id = target_version
          AND (obligation.due_type <> 'ATTENDANCE' OR EXISTS (
            SELECT 1 FROM orthodontic_obligation_due_events due_event
            WHERE due_event.clinic_id = obligation.clinic_id AND due_event.obligation_id = obligation.id
          ))
          AND (charge.id IS NULL OR charge.amount <> obligation.amount OR charge.source <> 'AGREEMENT_OBLIGATION');
        IF missing_charge <> 0 THEN RAISE EXCEPTION 'every recognized active agreement obligation must have one matching charge' USING ERRCODE = '23514'; END IF;
      END IF;
      RETURN NULL;
    END $$;

    CREATE FUNCTION orthodontic_assert_attendance_charge_recognition() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE payload jsonb; obligation_key uuid; attendance_due_type varchar(20); due_event_count integer; charge_count integer;
    BEGIN
      payload := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
      obligation_key := CASE WHEN TG_TABLE_NAME = 'charges' THEN (payload ->> 'agreement_obligation_id')::uuid ELSE (payload ->> 'obligation_id')::uuid END;
      IF obligation_key IS NULL THEN RETURN NULL; END IF;
      SELECT due_type INTO attendance_due_type FROM orthodontic_agreement_obligations WHERE id = obligation_key;
      IF attendance_due_type = 'ATTENDANCE' THEN
        SELECT COUNT(*) INTO due_event_count FROM orthodontic_obligation_due_events WHERE obligation_id = obligation_key;
        SELECT COUNT(*) INTO charge_count FROM charges WHERE agreement_obligation_id = obligation_key AND source = 'AGREEMENT_OBLIGATION';
        IF due_event_count <> charge_count THEN
          RAISE EXCEPTION 'attendance obligation due event and charge must be recognized atomically' USING ERRCODE = '23514';
        END IF;
      END IF;
      RETURN NULL;
    END $$;

    CREATE CONSTRAINT TRIGGER orthodontic_attendance_due_event_charge_guard
      AFTER INSERT OR UPDATE OR DELETE ON orthodontic_obligation_due_events
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
      EXECUTE FUNCTION orthodontic_assert_attendance_charge_recognition();
    CREATE CONSTRAINT TRIGGER orthodontic_attendance_charge_due_event_guard
      AFTER INSERT OR UPDATE OR DELETE ON charges
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
      EXECUTE FUNCTION orthodontic_assert_attendance_charge_recognition();

    DROP VIEW patient_financial_balances;
    CREATE VIEW patient_financial_balances AS
    SELECT balance.clinic_id, balance.patient_id,
      COALESCE(SUM(balance.effective_amount), 0)::numeric(12,2) AS effective_charges,
      COALESCE(SUM(balance.net_paid), 0)::numeric(12,2) AS net_paid,
      COALESCE(SUM(balance.outstanding_amount), 0)::numeric(12,2) AS outstanding_amount
    FROM charge_financial_balances balance
    JOIN charges charge ON charge.clinic_id = balance.clinic_id AND charge.id = balance.id
    LEFT JOIN orthodontic_agreement_obligations obligation
      ON obligation.clinic_id = charge.clinic_id AND obligation.id = charge.agreement_obligation_id
    LEFT JOIN orthodontic_obligation_due_events due_event
      ON due_event.clinic_id = obligation.clinic_id AND due_event.obligation_id = obligation.id
    WHERE balance.status = 'ACTIVE'
      AND (obligation.id IS NULL OR obligation.due_type <> 'ATTENDANCE' OR due_event.id IS NOT NULL)
    GROUP BY balance.clinic_id, balance.patient_id;
  `)
}

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.raw(`
    DROP VIEW patient_financial_balances;
    CREATE VIEW patient_financial_balances AS
    SELECT clinic_id, patient_id,
      COALESCE(SUM(effective_amount), 0)::numeric(12,2) AS effective_charges,
      COALESCE(SUM(net_paid), 0)::numeric(12,2) AS net_paid,
      COALESCE(SUM(outstanding_amount), 0)::numeric(12,2) AS outstanding_amount
    FROM charge_financial_balances
    WHERE status = 'ACTIVE'
    GROUP BY clinic_id, patient_id;

    DROP TRIGGER IF EXISTS orthodontic_attendance_charge_due_event_guard ON charges;
    DROP TRIGGER IF EXISTS orthodontic_attendance_due_event_charge_guard ON orthodontic_obligation_due_events;
    DROP FUNCTION IF EXISTS orthodontic_assert_attendance_charge_recognition();

    CREATE OR REPLACE FUNCTION orthodontic_assert_active_schedule() RETURNS trigger LANGUAGE plpgsql AS $$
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
  `)
}
