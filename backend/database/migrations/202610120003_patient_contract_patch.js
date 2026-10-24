/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  const permission = await knex("permissions").select("id").where("code", "patients.view").first();
  if (!permission) throw new Error("patients.view permission must exist before applying the patient contract patch");

  const callCenterRoles = await knex("roles").select("id", "clinic_id").where("code", "CALL_CENTER");
  if (callCenterRoles.length > 0) {
    await knex("role_permissions").insert(callCenterRoles.map((role) => ({
      clinic_id: role.clinic_id,
      role_id: role.id,
      permission_id: permission.id,
    }))).onConflict(["role_id", "permission_id"]).ignore();
  }
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  const permission = await knex("permissions").select("id").where("code", "patients.view").first();
  if (!permission) return;
  const roleIds = await knex("roles").where("code", "CALL_CENTER").pluck("id");
  if (roleIds.length > 0) {
    await knex("role_permissions").whereIn("role_id", roleIds).where("permission_id", permission.id).delete();
  }
};
