/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    ALTER TABLE visits
      ADD COLUMN case_context_reviewed_at timestamptz,
      ADD COLUMN case_context_reviewed_by uuid,
      ADD COLUMN reviewed_case_id uuid,
      ADD COLUMN reviewed_case_version integer,
      ADD COLUMN reviewed_plan_id uuid,
      ADD COLUMN reviewed_plan_version integer,
      ADD COLUMN case_context_visit_version integer;

    ALTER TABLE visits
      ADD CONSTRAINT visits_case_context_reviewer_fk
        FOREIGN KEY (clinic_id, case_context_reviewed_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      ADD CONSTRAINT visits_reviewed_case_fk
        FOREIGN KEY (clinic_id, reviewed_case_id) REFERENCES orthodontic_cases(clinic_id, id) ON DELETE RESTRICT,
      ADD CONSTRAINT visits_reviewed_plan_fk
        FOREIGN KEY (clinic_id, reviewed_plan_id) REFERENCES treatment_plans(clinic_id, id) ON DELETE RESTRICT,
      ADD CONSTRAINT visits_case_context_review_shape_check CHECK (
        (case_context_reviewed_at IS NULL AND case_context_reviewed_by IS NULL AND reviewed_case_id IS NULL
          AND reviewed_case_version IS NULL AND reviewed_plan_id IS NULL AND reviewed_plan_version IS NULL
          AND case_context_visit_version IS NULL)
        OR
        (case_context_reviewed_at IS NOT NULL AND case_context_reviewed_by IS NOT NULL AND reviewed_case_id IS NOT NULL
          AND reviewed_case_version > 0 AND case_context_visit_version > 0
          AND ((reviewed_plan_id IS NULL AND reviewed_plan_version IS NULL)
            OR (reviewed_plan_id IS NOT NULL AND reviewed_plan_version > 0)))
      );
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  const [{ count }] = await knex('visits').whereNotNull('case_context_reviewed_at').count('* as count');
  if (Number(count) > 0) throw new Error('Cannot remove recorded clinical case-context reviews');
  await knex.raw(`
    ALTER TABLE visits
      DROP CONSTRAINT visits_case_context_review_shape_check,
      DROP CONSTRAINT visits_reviewed_plan_fk,
      DROP CONSTRAINT visits_reviewed_case_fk,
      DROP CONSTRAINT visits_case_context_reviewer_fk,
      DROP COLUMN case_context_visit_version,
      DROP COLUMN reviewed_plan_version,
      DROP COLUMN reviewed_plan_id,
      DROP COLUMN reviewed_case_version,
      DROP COLUMN reviewed_case_id,
      DROP COLUMN case_context_reviewed_by,
      DROP COLUMN case_context_reviewed_at;
  `);
};
