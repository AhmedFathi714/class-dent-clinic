/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    ALTER TABLE employee_compensation_adjustments
      DROP CONSTRAINT employee_compensation_adjustments_adjustment_type_check;
    ALTER TABLE employee_compensation_adjustments
      ADD CONSTRAINT employee_compensation_adjustments_adjustment_type_check
      CHECK (adjustment_type IN (
        'BONUS','DEDUCTION','ADVANCE','OVERTIME_ADJUSTMENT','SALARY_PAYMENT','MANUAL_ADJUSTMENT',
        'OVERTIME_MANUAL','REIMBURSEMENT','OTHER'
      ));
  `);
}

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  const incompatible = await knex('employee_compensation_adjustments')
    .whereIn('adjustment_type', ['OVERTIME_ADJUSTMENT', 'SALARY_PAYMENT', 'MANUAL_ADJUSTMENT'])
    .first()
  if (incompatible) throw new Error('Cannot rollback compensation ledger types while canonical V1 entries exist')
  await knex.raw(`
    ALTER TABLE employee_compensation_adjustments
      DROP CONSTRAINT employee_compensation_adjustments_adjustment_type_check;
    ALTER TABLE employee_compensation_adjustments
      ADD CONSTRAINT employee_compensation_adjustments_adjustment_type_check
      CHECK (adjustment_type IN ('BONUS','DEDUCTION','ADVANCE','OVERTIME_MANUAL','REIMBURSEMENT','OTHER'));
  `);
}
