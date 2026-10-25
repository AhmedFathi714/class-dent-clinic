const PERMISSION = "appointments.outcome.correct";
const ROLE_CODES = ["OWNER", "RECEPTION"];

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex("permissions")
    .insert({
      id: knex.raw("gen_random_uuid()"),
      code: PERMISSION,
      description: "Correct a finalized appointment outcome with an audited history entry",
      is_active: true,
    })
    .onConflict("code")
    .merge({ is_active: true });

  const permission = await knex("permissions").select("id").where({ code: PERMISSION }).first();
  const roles = await knex("roles").select("id", "clinic_id").whereIn("code", ROLE_CODES);
  if (permission && roles.length) {
    await knex("role_permissions")
      .insert(roles.map((role) => ({
        clinic_id: role.clinic_id,
        role_id: role.id,
        permission_id: permission.id,
      })))
      .onConflict(["role_id", "permission_id"])
      .ignore();
  }
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  const permission = await knex("permissions").select("id").where({ code: PERMISSION }).first();
  if (!permission) return;
  await knex("role_permissions").where({ permission_id: permission.id }).delete();
  await knex("permissions").where({ id: permission.id }).delete();
};
