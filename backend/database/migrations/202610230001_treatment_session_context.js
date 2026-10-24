exports.up = async function (knex) {
  await knex.raw(`
    ALTER TABLE visits ADD COLUMN follow_up_plan_item_id uuid,
      ADD COLUMN follow_up_plan_version integer,
      ADD CONSTRAINT visits_follow_up_plan_item_fk FOREIGN KEY (clinic_id, follow_up_plan_item_id)
        REFERENCES treatment_plan_items(clinic_id, id) ON DELETE RESTRICT;
    ALTER TABLE follow_up_tasks ADD COLUMN treatment_plan_item_id uuid,
      ADD COLUMN treatment_plan_version integer,
      ADD CONSTRAINT follow_up_treatment_plan_item_fk FOREIGN KEY (clinic_id, treatment_plan_item_id)
        REFERENCES treatment_plan_items(clinic_id, id) ON DELETE RESTRICT;
    ALTER TABLE appointments ADD COLUMN treatment_request_id uuid,
      ADD CONSTRAINT appointments_treatment_request_fk FOREIGN KEY (clinic_id, treatment_request_id)
        REFERENCES follow_up_tasks(clinic_id, id) ON DELETE RESTRICT;
    CREATE INDEX appointments_treatment_request_idx ON appointments(treatment_request_id)
      WHERE treatment_request_id IS NOT NULL;
    CREATE TABLE treatment_slot_exceptions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), clinic_id uuid NOT NULL,
      follow_up_task_id uuid NOT NULL, branch_id uuid NOT NULL, patient_id uuid NOT NULL,
      doctor_id uuid NOT NULL, plan_item_id uuid NOT NULL, plan_version integer NOT NULL,
      original_duration integer NOT NULL CHECK (original_duration BETWEEN 1 AND 720),
      proposed_duration integer NOT NULL CHECK (proposed_duration > 0 AND proposed_duration < original_duration),
      starts_at timestamptz NOT NULL, status text NOT NULL DEFAULT 'PENDING_APPROVAL'
        CHECK (status IN ('PENDING_APPROVAL','APPROVED','REJECTED','FULL_DURATION_REQUIRED','BOOKED')),
      version integer NOT NULL DEFAULT 1 CHECK (version > 0),
      request_note text, decision_note text, decision_method text
        CHECK (decision_method IN ('DOCTOR_ACCOUNT','VERBAL','PHONE','IN_PERSON')),
      approved_duration integer CHECK (approved_duration > 0 AND approved_duration <= proposed_duration),
      requested_by uuid NOT NULL, decided_by uuid, decided_at timestamptz,
      idempotency_key text NOT NULL, appointment_id uuid,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (clinic_id, id), UNIQUE (clinic_id, idempotency_key),
      FOREIGN KEY (clinic_id, follow_up_task_id) REFERENCES follow_up_tasks(clinic_id,id),
      FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id,id),
      FOREIGN KEY (clinic_id, patient_id) REFERENCES patients(clinic_id,id),
      FOREIGN KEY (clinic_id, doctor_id) REFERENCES doctor_profiles(clinic_id,id),
      FOREIGN KEY (clinic_id, plan_item_id) REFERENCES treatment_plan_items(clinic_id,id),
      FOREIGN KEY (clinic_id, requested_by) REFERENCES users(clinic_id,id),
      FOREIGN KEY (clinic_id, decided_by) REFERENCES users(clinic_id,id),
      FOREIGN KEY (clinic_id, appointment_id) REFERENCES appointments(clinic_id,id),
      CHECK ((status='PENDING_APPROVAL' AND decided_by IS NULL AND decided_at IS NULL)
        OR (status<>'PENDING_APPROVAL' AND decided_by IS NOT NULL AND decided_at IS NOT NULL AND decision_method IS NOT NULL)),
      CHECK ((status IN ('APPROVED','BOOKED') AND approved_duration IS NOT NULL)
        OR (status NOT IN ('APPROVED','BOOKED') AND approved_duration IS NULL)),
      CHECK ((status='BOOKED') = (appointment_id IS NOT NULL))
    );
    CREATE INDEX treatment_slot_exception_queue_idx ON treatment_slot_exceptions(clinic_id,branch_id,status,created_at);
    CREATE UNIQUE INDEX treatment_slot_exception_pending_idx ON treatment_slot_exceptions
      (clinic_id,follow_up_task_id,starts_at,proposed_duration) WHERE status IN ('PENDING_APPROVAL','APPROVED');
  `);
};

exports.down = async function () {
  throw new Error('Treatment session context is clinical history; use a reviewed forward migration.');
};
