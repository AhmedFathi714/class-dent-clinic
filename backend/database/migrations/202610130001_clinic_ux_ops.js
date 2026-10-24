const permissions = ["finance_requests.view", "finance_requests.create", "finance_requests.review"];

exports.up = async function up(knex) {
  await knex.raw(`
    ALTER TABLE services
      ADD COLUMN category varchar(80) NOT NULL DEFAULT 'GENERAL';
    UPDATE services SET category = CASE
      WHEN name IN ('حشو') THEN 'RESTORATIVE'
      WHEN name IN ('حشو عصب', 'علاج عصب') THEN 'ENDODONTIC'
      WHEN name IN ('خلع', 'خلع جراحي') THEN 'SURGERY'
      WHEN name IN ('تركيبات', 'تركيب مؤقت', 'تركيب دائم') THEN 'PROSTHODONTIC'
      WHEN name IN ('زراعة') THEN 'IMPLANTOLOGY'
      WHEN name IN ('تنظيف', 'تنظيف أسنان') THEN 'PREVENTIVE'
      WHEN name IN ('تقويم') THEN 'ORTHODONTIC'
      WHEN name IN ('تبييض') THEN 'COSMETIC'
      ELSE 'GENERAL'
    END;

    ALTER TABLE visit_service_lines
      ADD COLUMN tooth_numbers smallint[] NOT NULL DEFAULT '{}',
      ADD COLUMN note text,
      ADD COLUMN zero_charge_reason text,
      ADD CONSTRAINT visit_service_lines_teeth_check
        CHECK (tooth_numbers <@ ARRAY[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32]::smallint[]),
      ADD CONSTRAINT visit_service_lines_zero_reason_check
        CHECK (actual_charge > 0 OR nullif(btrim(zero_charge_reason), '') IS NOT NULL) NOT VALID;

    ALTER TABLE visits
      ADD COLUMN outcome varchar(40),
      ADD CONSTRAINT visits_outcome_check
        CHECK (outcome IS NULL OR outcome IN ('PERFORMED_SERVICES','CONSULTATION_NO_PROCEDURE'));

    ALTER TABLE reception_handoffs
      ADD COLUMN follow_up_date date,
      ADD COLUMN preferred_doctor_id uuid,
      ADD CONSTRAINT reception_handoffs_preferred_doctor_fk
        FOREIGN KEY (clinic_id, preferred_doctor_id) REFERENCES doctor_profiles(clinic_id, id) ON DELETE RESTRICT;

    CREATE TABLE finance_approval_requests (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      branch_id uuid NOT NULL,
      requested_by uuid NOT NULL,
      amount numeric(12,2) NOT NULL CHECK (amount > 0),
      category_id uuid NOT NULL,
      payment_method varchar(30) NOT NULL CHECK (payment_method IN ('CASH','CARD','INSTAPAY','BANK_TRANSFER')),
      paid_to varchar(160),
      description varchar(240),
      note text,
      requested_business_date date NOT NULL,
      status varchar(30) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','READY_TO_EXECUTE','EXECUTED','REJECTED','CANCELLED')),
      idempotency_key varchar(120) NOT NULL,
      reviewed_by uuid,
      reviewed_at timestamptz,
      reviewer_note text,
      resulting_expense_id uuid,
      executed_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT finance_requests_branch_fk FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT finance_requests_requester_fk FOREIGN KEY (clinic_id, requested_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT finance_requests_category_fk FOREIGN KEY (clinic_id, category_id) REFERENCES expense_categories(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT finance_requests_reviewer_fk FOREIGN KEY (clinic_id, reviewed_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT finance_requests_expense_fk FOREIGN KEY (clinic_id, resulting_expense_id) REFERENCES expenses(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT finance_requests_clinic_id_unique UNIQUE (clinic_id, id),
      CONSTRAINT finance_requests_idempotency_unique UNIQUE (clinic_id, idempotency_key),
      CONSTRAINT finance_requests_expense_unique UNIQUE (resulting_expense_id),
      CONSTRAINT finance_requests_review_check CHECK (
        (status = 'PENDING' AND reviewed_by IS NULL AND reviewed_at IS NULL)
        OR (status <> 'PENDING' AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)
      ),
      CONSTRAINT finance_requests_execution_check CHECK (
        (status = 'EXECUTED' AND resulting_expense_id IS NOT NULL AND executed_at IS NOT NULL)
        OR (status <> 'EXECUTED' AND resulting_expense_id IS NULL AND executed_at IS NULL)
      )
    );
    CREATE INDEX finance_requests_queue_idx ON finance_approval_requests (clinic_id, status, created_at);
    CREATE INDEX finance_requests_business_day_idx ON finance_approval_requests (clinic_id, branch_id, requested_business_date);
    CREATE TRIGGER finance_requests_set_updated_at BEFORE UPDATE ON finance_approval_requests FOR EACH ROW EXECUTE FUNCTION set_updated_at();

    CREATE TABLE employee_compensation_adjustments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      employee_id uuid NOT NULL,
      adjustment_type varchar(30) NOT NULL CHECK (adjustment_type IN ('BONUS','DEDUCTION','ADVANCE','OVERTIME_MANUAL','REIMBURSEMENT','OTHER')),
      amount numeric(14,2) NOT NULL CHECK (amount > 0),
      business_date date NOT NULL,
      reason text NOT NULL,
      source_expense_id uuid,
      created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT compensation_adjustments_employee_fk FOREIGN KEY (clinic_id, employee_id) REFERENCES employees(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT compensation_adjustments_expense_fk FOREIGN KEY (clinic_id, source_expense_id) REFERENCES expenses(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT compensation_adjustments_actor_fk FOREIGN KEY (clinic_id, created_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT compensation_adjustments_expense_unique UNIQUE (source_expense_id)
    );
    CREATE INDEX compensation_adjustments_employee_idx ON employee_compensation_adjustments (clinic_id, employee_id, business_date DESC, created_at DESC);
  `);

  for (const code of permissions) {
    await knex("permissions").insert({ id: knex.raw("gen_random_uuid()"), code, description: code, is_active: true })
      .onConflict("code").merge({ description: code, is_active: true });
  }
  const rows = await knex("permissions").select("id", "code").whereIn("code", permissions);
  const ids = Object.fromEntries(rows.map((row) => [row.code, row.id]));
  const roles = await knex("roles").select("id", "clinic_id", "code").whereIn("code", ["OWNER", "RECEPTION"]);
  const assignments = roles.flatMap((role) => {
    const codes = role.code === "OWNER" ? permissions : ["finance_requests.create"];
    return codes.map((code) => ({ clinic_id: role.clinic_id, role_id: role.id, permission_id: ids[code] }));
  });
  if (assignments.length) await knex("role_permissions").insert(assignments).onConflict(["role_id", "permission_id"]).ignore();
};

exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists("employee_compensation_adjustments");
  await knex.schema.dropTableIfExists("finance_approval_requests");
  await knex.raw(`
    ALTER TABLE visits DROP CONSTRAINT IF EXISTS visits_outcome_check;
    ALTER TABLE visits DROP COLUMN IF EXISTS outcome;
    ALTER TABLE reception_handoffs DROP CONSTRAINT IF EXISTS reception_handoffs_preferred_doctor_fk;
    ALTER TABLE reception_handoffs DROP COLUMN IF EXISTS preferred_doctor_id;
    ALTER TABLE reception_handoffs DROP COLUMN IF EXISTS follow_up_date;
    ALTER TABLE visit_service_lines DROP CONSTRAINT IF EXISTS visit_service_lines_zero_reason_check;
    ALTER TABLE visit_service_lines DROP CONSTRAINT IF EXISTS visit_service_lines_teeth_check;
    ALTER TABLE visit_service_lines DROP COLUMN IF EXISTS zero_charge_reason;
    ALTER TABLE visit_service_lines DROP COLUMN IF EXISTS note;
    ALTER TABLE visit_service_lines DROP COLUMN IF EXISTS tooth_numbers;
    ALTER TABLE services DROP COLUMN IF EXISTS category;
  `);
  const ids = (await knex("permissions").select("id").whereIn("code", permissions)).map((row) => row.id);
  if (ids.length) {
    await knex("role_permissions").whereIn("permission_id", ids).delete();
    await knex("permissions").whereIn("id", ids).delete();
  }
};
