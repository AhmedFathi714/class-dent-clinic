/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    ALTER TABLE treatment_plans DROP CONSTRAINT treatment_plans_status_check;
    ALTER TABLE treatment_plans ADD CONSTRAINT treatment_plans_status_check
      CHECK (status IN ('PROPOSED','IN_PROGRESS','COMPLETED','CANCELLED','SUPERSEDED'));

    CREATE TABLE treatment_plan_revisions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      treatment_plan_id uuid NOT NULL,
      source_visit_id uuid,
      changed_by uuid,
      previous_value jsonb,
      new_value jsonb NOT NULL,
      change_reason text,
      changed_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT treatment_plan_revisions_plan_fk FOREIGN KEY (clinic_id, treatment_plan_id) REFERENCES treatment_plans(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT treatment_plan_revisions_visit_fk FOREIGN KEY (clinic_id, source_visit_id) REFERENCES visits(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT treatment_plan_revisions_actor_fk FOREIGN KEY (clinic_id, changed_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT
    );
    CREATE INDEX treatment_plan_revisions_plan_idx ON treatment_plan_revisions (clinic_id, treatment_plan_id, changed_at DESC);

    WITH ranked AS (
      SELECT id, clinic_id, patient_id, status,
             row_number() OVER (PARTITION BY clinic_id, patient_id ORDER BY updated_at DESC, created_at DESC, id DESC) AS active_rank
      FROM treatment_plans
      WHERE status IN ('PROPOSED','IN_PROGRESS')
    ), superseded AS (
      UPDATE treatment_plans plan
      SET status = 'SUPERSEDED', version = version + 1
      FROM ranked
      WHERE plan.id = ranked.id AND ranked.active_rank > 1
      RETURNING plan.id, plan.clinic_id, plan.source_visit_id, ranked.status AS previous_status, plan.status AS new_status
    )
    INSERT INTO treatment_plan_revisions (clinic_id, treatment_plan_id, source_visit_id, previous_value, new_value, change_reason)
    SELECT clinic_id, id, source_visit_id,
           jsonb_build_object('status', previous_status),
           jsonb_build_object('status', new_status),
           'Canonical single-active-plan migration'
    FROM superseded;

    CREATE UNIQUE INDEX treatment_plans_one_active_patient_idx
      ON treatment_plans (clinic_id, patient_id)
      WHERE status IN ('PROPOSED','IN_PROGRESS');

    ALTER TABLE dental_chart_events DROP CONSTRAINT dental_chart_events_condition_check;
    ALTER TABLE dental_chart_events ADD CONSTRAINT dental_chart_events_condition_check
      CHECK (condition IN ('HEALTHY','CARIES','FILLED','MISSING','FRACTURE','CROWN','ROOT_CANAL','IMPLANT','OTHER'));
  `)
}

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  const fracture = await knex('dental_chart_events').where({ condition: 'FRACTURE' }).first()
  if (fracture) throw new Error('Cannot roll back while FRACTURE dental events exist')
  await knex.raw(`
    ALTER TABLE dental_chart_events DROP CONSTRAINT dental_chart_events_condition_check;
    ALTER TABLE dental_chart_events ADD CONSTRAINT dental_chart_events_condition_check
      CHECK (condition IN ('HEALTHY','CARIES','FILLED','MISSING','CROWN','ROOT_CANAL','IMPLANT','OTHER'));
    DROP INDEX treatment_plans_one_active_patient_idx;
    DROP TABLE treatment_plan_revisions;
    UPDATE treatment_plans SET status = 'CANCELLED' WHERE status = 'SUPERSEDED';
    ALTER TABLE treatment_plans DROP CONSTRAINT treatment_plans_status_check;
    ALTER TABLE treatment_plans ADD CONSTRAINT treatment_plans_status_check
      CHECK (status IN ('PROPOSED','IN_PROGRESS','COMPLETED','CANCELLED'));
  `)
}
