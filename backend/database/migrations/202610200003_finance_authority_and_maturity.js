const permissions = [
  ["treatment_billing.activate", "Activate accepted ordinary treatment billing terms"],
  ["treatment_terms.recognize", "Recognize due fixed-date treatment terms"],
];

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  for (const [code, description] of permissions) {
    await knex("permissions")
      .insert({ code, description, is_active: true })
      .onConflict("code")
      .merge({ description, is_active: true });
  }

  const rows = await knex("permissions").select("id", "code").whereIn("code", permissions.map(([code]) => code));
  const permissionId = Object.fromEntries(rows.map((row) => [row.code, row.id]));
  const roles = await knex("roles").select("id", "clinic_id", "code").whereIn("code", ["OWNER", "RECEPTION"]);
  const mappings = roles.flatMap((role) => {
    const codes = role.code === "OWNER"
      ? ["treatment_billing.activate", "treatment_terms.recognize"]
      : ["treatment_billing.activate"];
    return codes.map((code) => ({ clinic_id: role.clinic_id, role_id: role.id, permission_id: permissionId[code] }));
  });
  if (mappings.length) await knex("role_permissions").insert(mappings).onConflict(["role_id", "permission_id"]).ignore();
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  const rows = await knex("permissions").select("id").whereIn("code", permissions.map(([code]) => code));
  const ids = rows.map((row) => row.id);
  if (ids.length) await knex("role_permissions").whereIn("permission_id", ids).delete();
  await knex("permissions").whereIn("code", permissions.map(([code]) => code)).delete();
};
