const legacyPurposes = [
  'FIRST_VISIT', 'CONSULTATION', 'FOLLOW_UP', 'TREATMENT_SESSION',
  'ORTHODONTIC_FOLLOW_UP', 'EMERGENCY', 'OTHER',
]

const currentPurposes = [
  'DENTAL_EXAM', 'ORTHODONTIC_EXAM', 'GENERAL_FOLLOW_UP',
  'ORTHODONTIC_FOLLOW_UP', 'PROSTHODONTIC_FOLLOW_UP', 'IMPLANT_FOLLOW_UP',
]

const purposeSql = [...new Set([...legacyPurposes, ...currentPurposes])]
  .map((value) => `'${value}'`).join(',')

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    ALTER TABLE appointments DROP CONSTRAINT appointments_journey_check;
    ALTER TABLE appointments ADD CONSTRAINT appointments_journey_check CHECK (
      journey_state IN ('NOT_STARTED','ARRIVED','WAITING','WITH_DOCTOR','AWAITING_PAYMENT','READY_TO_RETURN_TO_DOCTOR','READY_FOR_CHECKOUT','COMPLETED')
    );

    ALTER TABLE appointments DROP CONSTRAINT appointments_purpose_check;
    ALTER TABLE appointments ADD CONSTRAINT appointments_purpose_check CHECK (purpose IN (${purposeSql}));

    ALTER TABLE visits DROP CONSTRAINT visits_follow_up_booking_purpose_check;
    ALTER TABLE visits ADD CONSTRAINT visits_follow_up_booking_purpose_check
      CHECK (follow_up_booking_purpose IS NULL OR follow_up_booking_purpose IN (${purposeSql}));

    ALTER TABLE follow_up_tasks DROP CONSTRAINT follow_up_tasks_booking_purpose_check;
    ALTER TABLE follow_up_tasks ADD CONSTRAINT follow_up_tasks_booking_purpose_check
      CHECK (booking_purpose IS NULL OR booking_purpose IN (${purposeSql}));

    ALTER TABLE appointment_waitlist_requests DROP CONSTRAINT appointment_waitlist_purpose_check;
    ALTER TABLE appointment_waitlist_requests ADD CONSTRAINT appointment_waitlist_purpose_check
      CHECK (purpose IN (${purposeSql}));

    CREATE TABLE patient_initial_examinations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      appointment_id uuid,
      exam_kind varchar(30) NOT NULL,
      source varchar(30) NOT NULL,
      fee_amount numeric(12,2),
      outcome_status varchar(20) NOT NULL,
      verified_by uuid NOT NULL,
      verified_at timestamptz NOT NULL DEFAULT now(),
      completed_visit_id uuid,
      completed_at timestamptz,
      cancelled_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT patient_initial_exams_patient_fk FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_initial_exams_appointment_fk FOREIGN KEY (clinic_id, appointment_id) REFERENCES appointments(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_initial_exams_actor_fk FOREIGN KEY (clinic_id, verified_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT patient_initial_exams_visit_fk FOREIGN KEY (completed_visit_id) REFERENCES visits(id) ON DELETE RESTRICT,
      CONSTRAINT patient_initial_exams_clinic_id_unique UNIQUE (clinic_id, id),
      CONSTRAINT patient_initial_exams_appointment_unique UNIQUE (appointment_id),
      CONSTRAINT patient_initial_exams_kind_check CHECK (exam_kind IN ('DENTAL_EXAM','ORTHODONTIC_EXAM')),
      CONSTRAINT patient_initial_exams_source_check CHECK (source IN ('ATTENDANCE','HISTORY_VERIFICATION')),
      CONSTRAINT patient_initial_exams_status_check CHECK (outcome_status IN ('PENDING','COMPLETED','CANCELLED')),
      CONSTRAINT patient_initial_exams_amount_check CHECK (fee_amount IS NULL OR fee_amount > 0),
      CONSTRAINT patient_initial_exams_shape_check CHECK (
        (source = 'ATTENDANCE' AND appointment_id IS NOT NULL AND fee_amount IS NOT NULL)
        OR (source = 'HISTORY_VERIFICATION' AND appointment_id IS NULL AND fee_amount IS NULL AND outcome_status = 'COMPLETED')
      ),
      CONSTRAINT patient_initial_exams_completion_check CHECK (
        (outcome_status = 'COMPLETED' AND completed_at IS NOT NULL)
        OR (outcome_status <> 'COMPLETED' AND completed_at IS NULL AND completed_visit_id IS NULL)
      )
    );
    CREATE UNIQUE INDEX patient_initial_exams_one_open_or_completed_idx
      ON patient_initial_examinations (clinic_id, patient_id)
      WHERE outcome_status IN ('PENDING','COMPLETED');
    CREATE INDEX patient_initial_exams_patient_history_idx
      ON patient_initial_examinations (clinic_id, patient_id, created_at DESC);

    ALTER TABLE charges ADD COLUMN initial_examination_id uuid;
    ALTER TABLE charges ADD CONSTRAINT charges_initial_examination_fk
      FOREIGN KEY (clinic_id, initial_examination_id) REFERENCES patient_initial_examinations(clinic_id, id) ON DELETE RESTRICT;
    ALTER TABLE charges ADD CONSTRAINT charges_initial_examination_unique UNIQUE (initial_examination_id);
    ALTER TABLE charges DROP CONSTRAINT charges_source_shape_check;
    ALTER TABLE charges DROP CONSTRAINT charges_source_check;
    ALTER TABLE charges ADD CONSTRAINT charges_source_check
      CHECK (source IN ('PERFORMED_SERVICE','APPROVED_ADJUSTMENT','AGREEMENT_OBLIGATION','INITIAL_EXAMINATION'));
    ALTER TABLE charges ADD CONSTRAINT charges_source_shape_check CHECK (
      (source = 'PERFORMED_SERVICE' AND visit_id IS NOT NULL AND service_line_id IS NOT NULL AND doctor_id IS NOT NULL AND service_id IS NOT NULL AND agreement_obligation_id IS NULL AND initial_examination_id IS NULL)
      OR (source = 'AGREEMENT_OBLIGATION' AND visit_id IS NULL AND service_line_id IS NULL AND doctor_id IS NULL AND service_id IS NULL AND agreement_obligation_id IS NOT NULL AND initial_examination_id IS NULL)
      OR (source = 'INITIAL_EXAMINATION' AND visit_id IS NULL AND service_line_id IS NULL AND doctor_id IS NULL AND service_id IS NULL AND agreement_obligation_id IS NULL AND initial_examination_id IS NOT NULL)
      OR (source = 'APPROVED_ADJUSTMENT' AND initial_examination_id IS NULL)
    );

    ALTER TABLE orthodontic_agreement_versions
      ADD COLUMN payment_mode varchar(40) NOT NULL DEFAULT 'DOWN_PAYMENT_INSTALLMENTS',
      ADD COLUMN due_basis varchar(40) NOT NULL DEFAULT 'CALENDAR_DATE';
    ALTER TABLE orthodontic_agreement_versions ADD CONSTRAINT orthodontic_agreement_versions_payment_mode_check
      CHECK (payment_mode IN ('FULL_PAYMENT','DOWN_PAYMENT_INSTALLMENTS'));
    ALTER TABLE orthodontic_agreement_versions ADD CONSTRAINT orthodontic_agreement_versions_due_basis_check
      CHECK (due_basis IN ('CALENDAR_DATE','QUALIFYING_ATTENDANCE'));

    ALTER TABLE orthodontic_agreement_obligations DROP CONSTRAINT orthodontic_obligations_due_check;
    ALTER TABLE orthodontic_agreement_obligations ADD CONSTRAINT orthodontic_obligations_due_check CHECK (
      (due_type = 'DATE' AND due_date IS NOT NULL AND milestone_code IS NULL)
      OR (due_type = 'MILESTONE' AND due_date IS NULL AND milestone_code IS NOT NULL)
      OR (due_type = 'ATTENDANCE' AND due_date IS NULL AND milestone_code IS NULL)
    );

    CREATE TABLE orthodontic_obligation_due_events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      obligation_id uuid NOT NULL,
      appointment_id uuid NOT NULL,
      due_date date NOT NULL,
      triggered_by uuid NOT NULL,
      triggered_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT orthodontic_due_events_obligation_fk FOREIGN KEY (clinic_id, obligation_id) REFERENCES orthodontic_agreement_obligations(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_due_events_appointment_fk FOREIGN KEY (clinic_id, appointment_id) REFERENCES appointments(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_due_events_actor_fk FOREIGN KEY (clinic_id, triggered_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT orthodontic_due_events_obligation_unique UNIQUE (obligation_id),
      CONSTRAINT orthodontic_due_events_occurrence_unique UNIQUE (clinic_id, appointment_id)
    );
    CREATE INDEX orthodontic_due_events_date_idx ON orthodontic_obligation_due_events (clinic_id, due_date, obligation_id);

    CREATE TRIGGER orthodontic_due_events_immutable
      BEFORE UPDATE OR DELETE ON orthodontic_obligation_due_events
      FOR EACH ROW EXECUTE FUNCTION orthodontic_prevent_financial_history_mutation();
  `)
}

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  const [exam, dueEvents, newPurpose, cashierJourney] = await Promise.all([
    knex('patient_initial_examinations').count({ count: '*' }).first(),
    knex('orthodontic_obligation_due_events').count({ count: '*' }).first(),
    knex('appointments').whereIn('purpose', currentPurposes.filter((value) => !legacyPurposes.includes(value))).count({ count: '*' }).first(),
    knex('appointments').whereIn('journey_state', ['AWAITING_PAYMENT', 'READY_TO_RETURN_TO_DOCTOR']).count({ count: '*' }).first(),
  ])
  if (Number(exam?.count ?? 0) || Number(dueEvents?.count ?? 0) || Number(newPurpose?.count ?? 0) || Number(cashierJourney?.count ?? 0)) {
    throw new Error('Cannot roll back confirmed billing rules after business history exists')
  }
  await knex.raw(`
    ALTER TABLE appointments DROP CONSTRAINT appointments_journey_check;
    ALTER TABLE appointments ADD CONSTRAINT appointments_journey_check CHECK (
      journey_state IN ('NOT_STARTED','ARRIVED','WAITING','WITH_DOCTOR','READY_FOR_CHECKOUT','COMPLETED')
    );
    DROP TRIGGER orthodontic_due_events_immutable ON orthodontic_obligation_due_events;
    DROP TABLE orthodontic_obligation_due_events;
    ALTER TABLE orthodontic_agreement_obligations DROP CONSTRAINT orthodontic_obligations_due_check;
    ALTER TABLE orthodontic_agreement_obligations ADD CONSTRAINT orthodontic_obligations_due_check CHECK (
      (due_type = 'DATE' AND due_date IS NOT NULL AND milestone_code IS NULL)
      OR (due_type = 'MILESTONE' AND due_date IS NULL AND milestone_code IS NOT NULL)
    );
    ALTER TABLE orthodontic_agreement_versions DROP CONSTRAINT orthodontic_agreement_versions_due_basis_check;
    ALTER TABLE orthodontic_agreement_versions DROP CONSTRAINT orthodontic_agreement_versions_payment_mode_check;
    ALTER TABLE orthodontic_agreement_versions DROP COLUMN due_basis;
    ALTER TABLE orthodontic_agreement_versions DROP COLUMN payment_mode;
    ALTER TABLE charges DROP CONSTRAINT charges_source_shape_check;
    ALTER TABLE charges DROP CONSTRAINT charges_source_check;
    ALTER TABLE charges DROP CONSTRAINT charges_initial_examination_unique;
    ALTER TABLE charges DROP CONSTRAINT charges_initial_examination_fk;
    ALTER TABLE charges DROP COLUMN initial_examination_id;
    ALTER TABLE charges ADD CONSTRAINT charges_source_check CHECK (source IN ('PERFORMED_SERVICE','APPROVED_ADJUSTMENT','AGREEMENT_OBLIGATION'));
    ALTER TABLE charges ADD CONSTRAINT charges_source_shape_check CHECK (
      (source = 'PERFORMED_SERVICE' AND visit_id IS NOT NULL AND service_line_id IS NOT NULL AND doctor_id IS NOT NULL AND service_id IS NOT NULL AND agreement_obligation_id IS NULL)
      OR (source = 'AGREEMENT_OBLIGATION' AND visit_id IS NULL AND service_line_id IS NULL AND doctor_id IS NULL AND service_id IS NULL AND agreement_obligation_id IS NOT NULL)
      OR source = 'APPROVED_ADJUSTMENT'
    );
    DROP TABLE patient_initial_examinations;
  `)
}
