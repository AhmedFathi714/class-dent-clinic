const patientPermissions = [
  "patients.search",
  "patients.view",
  "patients.create",
  "patients.update",
  "patients.deactivate",
  "patients.reactivate",
];

const roleMappings = {
  OWNER: patientPermissions,
  RECEPTION: ["patients.search", "patients.view", "patients.create", "patients.update"],
  CALL_CENTER: ["patients.search", "patients.create"],
  DOCTOR: ["patients.view"],
};

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  for (const code of patientPermissions) {
    await knex("permissions")
      .insert({ id: knex.raw("gen_random_uuid()"), code, description: code, is_active: true })
      .onConflict("code")
      .merge({ description: code, is_active: true });
  }

  const [roles, permissions] = await Promise.all([
    knex("roles").select("id", "clinic_id", "code").whereIn("code", Object.keys(roleMappings)),
    knex("permissions").select("id", "code").whereIn("code", patientPermissions),
  ]);
  const permissionIdByCode = Object.fromEntries(permissions.map((permission) => [permission.code, permission.id]));
  const assignments = roles.flatMap((role) => roleMappings[role.code].map((code) => ({
    clinic_id: role.clinic_id,
    role_id: role.id,
    permission_id: permissionIdByCode[code],
  })));
  if (assignments.length > 0) {
    await knex("role_permissions").insert(assignments).onConflict(["role_id", "permission_id"]).ignore();
  }
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  const removableCodes = ["patients.update", "patients.deactivate", "patients.reactivate"];
  const [roles, permissions] = await Promise.all([
    knex("roles").select("id", "code").whereIn("code", Object.keys(roleMappings)),
    knex("permissions").select("id", "code").whereIn("code", removableCodes),
  ]);
  const permissionIdByCode = Object.fromEntries(permissions.map((permission) => [permission.code, permission.id]));
  for (const role of roles) {
    const permissionIds = roleMappings[role.code]
      .filter((code) => removableCodes.includes(code))
      .map((code) => permissionIdByCode[code])
      .filter(Boolean);
    if (permissionIds.length > 0) {
      await knex("role_permissions").where("role_id", role.id).whereIn("permission_id", permissionIds).delete();
    }
  }
  await knex("permissions").whereIn("code", removableCodes).delete();
};
