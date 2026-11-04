const ROLE_CODE = "FINANCE_VIEWER";
const PERMISSION_CODE = "finance.viewer.read";

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex("permissions")
    .insert({
      id: knex.raw("gen_random_uuid()"),
      code: PERMISSION_CODE,
      description: "Read the Branch-scoped Finance Viewer projection",
      is_active: true,
    })
    .onConflict("code")
    .merge({
      description: "Read the Branch-scoped Finance Viewer projection",
      is_active: true,
    });

  const clinics = await knex("clinics").select("id");
  for (const clinic of clinics) {
    await knex("roles")
      .insert({
        id: knex.raw("gen_random_uuid()"),
        clinic_id: clinic.id,
        code: ROLE_CODE,
        name: "مراجع مالي",
        description: "Branch-scoped, read-only financial reconciliation",
        is_active: true,
      })
      .onConflict(["clinic_id", "code"])
      .merge({
        name: "مراجع مالي",
        description: "Branch-scoped, read-only financial reconciliation",
        is_active: true,
      });
  }

  const permission = await knex("permissions")
    .select("id")
    .where({ code: PERMISSION_CODE })
    .first();
  const roles = await knex("roles")
    .select("id", "clinic_id")
    .where({ code: ROLE_CODE });
  if (roles.length) {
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
  const roleIds = await knex("roles").where({ code: ROLE_CODE }).pluck("id");
  if (roleIds.length) {
    const assigned = await knex("user_roles").whereIn("role_id", roleIds).first();
    if (assigned) {
      throw new Error("Cannot roll back FINANCE_VIEWER while user assignments exist");
    }
    await knex("role_permissions").whereIn("role_id", roleIds).delete();
    await knex("roles").whereIn("id", roleIds).delete();
  }
  const permission = await knex("permissions")
    .where({ code: PERMISSION_CODE })
    .first();
  if (!permission) return;
  const stillUsed = await knex("role_permissions")
    .where({ permission_id: permission.id })
    .first();
  if (!stillUsed) await knex("permissions").where({ id: permission.id }).delete();
};
