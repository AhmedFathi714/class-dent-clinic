const permissions = ["doctors.view", "doctors.manage"];
const roleMappings = {
  OWNER: permissions,
  RECEPTION: ["doctors.view"],
  CALL_CENTER: ["doctors.view"],
  DOCTOR: ["doctors.view"],
};

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    CREATE TABLE doctor_profiles (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      employee_id uuid NOT NULL,
      specialty varchar(160),
      status varchar(20) NOT NULL DEFAULT 'ACTIVE',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT doctor_profiles_clinic_fk FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE RESTRICT,
      CONSTRAINT doctor_profiles_employee_fk
        FOREIGN KEY (clinic_id, employee_id) REFERENCES employees(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT doctor_profiles_employee_unique UNIQUE (employee_id),
      CONSTRAINT doctor_profiles_clinic_id_unique UNIQUE (clinic_id, id),
      CONSTRAINT doctor_profiles_status_check CHECK (status IN ('ACTIVE', 'INACTIVE'))
    );
    CREATE INDEX doctor_profiles_clinic_status_idx ON doctor_profiles (clinic_id, status);
    CREATE TRIGGER doctor_profiles_set_updated_at
      BEFORE UPDATE ON doctor_profiles FOR EACH ROW EXECUTE FUNCTION set_updated_at();
  `);
  for (const code of permissions) {
    await knex("permissions").insert({ id: knex.raw("gen_random_uuid()"), code, description: code, is_active: true })
      .onConflict("code").merge({ description: code, is_active: true });
  }
  const [roles, permissionRows] = await Promise.all([
    knex("roles").select("id", "clinic_id", "code").whereIn("code", Object.keys(roleMappings)),
    knex("permissions").select("id", "code").whereIn("code", permissions),
  ]);
  const ids = Object.fromEntries(permissionRows.map((row) => [row.code, row.id]));
  const assignments = roles.flatMap((role) => roleMappings[role.code].map((code) => ({ clinic_id: role.clinic_id, role_id: role.id, permission_id: ids[code] })));
  if (assignments.length) await knex("role_permissions").insert(assignments).onConflict(["role_id", "permission_id"]).ignore();
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  const ids = (await knex("permissions").select("id").whereIn("code", permissions)).map((row) => row.id);
  if (ids.length) {
    await knex("role_permissions").whereIn("permission_id", ids).delete();
    await knex("permissions").whereIn("id", ids).delete();
  }
  await knex.schema.dropTable("doctor_profiles");
};
