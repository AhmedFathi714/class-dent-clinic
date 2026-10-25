const ROLE_CODE = "CONFIRMATION_AGENT";
const PERMISSIONS = [
  "appointments.view",
  "appointments.cancel",
  "appointments.communication.view",
  "appointments.communication.manage",
  "contact_attempts.create",
  "notifications.view",
];

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  for (const code of PERMISSIONS) {
    await knex("permissions")
      .insert({
        id: knex.raw("gen_random_uuid()"),
        code,
        description: code,
        is_active: true,
      })
      .onConflict("code")
      .merge({ is_active: true });
  }
  const clinics = await knex("clinics").select("id");
  for (const clinic of clinics) {
    await knex("roles")
      .insert({
        id: knex.raw("gen_random_uuid()"),
        clinic_id: clinic.id,
        code: ROLE_CODE,
        name: "مسؤول تأكيد المواعيد",
        description: "Appointment confirmation and patient-requested cancellation only",
        is_active: true,
      })
      .onConflict(["clinic_id", "code"])
      .merge({
        name: "مسؤول تأكيد المواعيد",
        description: "Appointment confirmation and patient-requested cancellation only",
        is_active: true,
      });
  }

  const [roles, permissions] = await Promise.all([
    knex("roles").select("id", "clinic_id").where({ code: ROLE_CODE }),
    knex("permissions").select("id", "code").whereIn("code", PERMISSIONS),
  ]);
  const permissionIds = Object.fromEntries(permissions.map((row) => [row.code, row.id]));
  const assignments = roles.flatMap((role) =>
    PERMISSIONS.map((code) => ({
      clinic_id: role.clinic_id,
      role_id: role.id,
      permission_id: permissionIds[code],
    })),
  );
  if (assignments.length) {
    await knex("role_permissions")
      .insert(assignments)
      .onConflict(["role_id", "permission_id"])
      .ignore();
  }
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  const roleIds = await knex("roles").where({ code: ROLE_CODE }).pluck("id");
  if (!roleIds.length) return;
  await knex("role_permissions").whereIn("role_id", roleIds).delete();
  await knex("user_roles").whereIn("role_id", roleIds).delete();
  await knex("roles").whereIn("id", roleIds).delete();
};
