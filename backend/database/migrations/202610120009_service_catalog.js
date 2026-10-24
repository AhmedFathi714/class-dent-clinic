const permissions = ["services.view", "services.manage"];
const roleMappings = {
  OWNER: permissions,
  RECEPTION: ["services.view"],
  CALL_CENTER: ["services.view"],
  DOCTOR: ["services.view"],
};
const initialServices = ["كشف", "استشارة", "حشو", "علاج عصب", "تنظيف", "خلع", "تركيبات", "تقويم", "زراعة", "تبييض"];

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    CREATE TABLE services (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      name varchar(160) NOT NULL,
      reference_price numeric(12, 2) NOT NULL,
      status varchar(20) NOT NULL DEFAULT 'ACTIVE',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT services_clinic_fk FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE RESTRICT,
      CONSTRAINT services_clinic_id_unique UNIQUE (clinic_id, id),
      CONSTRAINT services_status_check CHECK (status IN ('ACTIVE', 'INACTIVE')),
      CONSTRAINT services_reference_price_check CHECK (reference_price >= 0)
    );
    CREATE INDEX services_clinic_status_name_idx ON services (clinic_id, status, name);
    CREATE TRIGGER services_set_updated_at
      BEFORE UPDATE ON services FOR EACH ROW EXECUTE FUNCTION set_updated_at();
  `);
  const clinics = await knex("clinics").select("id");
  for (const clinic of clinics) {
    for (const name of initialServices) {
      const exists = await knex("services").where({ clinic_id: clinic.id }).whereRaw("lower(name) = lower(?)", [name]).first();
      if (!exists) await knex("services").insert({ id: knex.raw("gen_random_uuid()"), clinic_id: clinic.id, name, reference_price: "200.00", status: "ACTIVE" });
    }
  }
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
  await knex.schema.dropTable("services");
};
