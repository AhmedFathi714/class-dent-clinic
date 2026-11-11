/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex("role_permissions as mapping")
    .whereExists(function receptionRole() {
      this.select(knex.raw("1"))
        .from("roles as role")
        .whereRaw("role.id = mapping.role_id")
        .whereRaw("role.clinic_id = mapping.clinic_id")
        .where("role.code", "RECEPTION");
    })
    .whereExists(function executionPermission() {
      this.select(knex.raw("1"))
        .from("permissions as permission")
        .whereRaw("permission.id = mapping.permission_id")
        .where("permission.code", "finance_requests.execute");
    })
    .delete();
};

/** @param {import('knex').Knex} knex */
exports.down = async function down() {
  throw new Error("Reception finance execution requires an approved assignment policy and cannot be restored automatically");
};
