/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex('branches as branch')
    .where('branch.code', 'MAIN')
    .whereExists(function clinicScope() {
      this.select(knex.raw('1')).from('clinics as clinic').whereRaw('clinic.id = branch.clinic_id').where('clinic.code', 'CLASS_DENT')
    })
    .update({ name: 'فيصل' })
}

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex('branches as branch')
    .where({ 'branch.code': 'MAIN', 'branch.name': 'فيصل' })
    .whereExists(function clinicScope() {
      this.select(knex.raw('1')).from('clinics as clinic').whereRaw('clinic.id = branch.clinic_id').where('clinic.code', 'CLASS_DENT')
    })
    .update({ name: 'الشيخ زايد' })
}
