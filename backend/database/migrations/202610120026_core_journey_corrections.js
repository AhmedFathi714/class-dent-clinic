exports.up = async function up(knex) {
  await knex.raw(`
    ALTER TABLE visits
      ADD COLUMN health_history_version integer,
      ADD COLUMN health_history_reviewed_at timestamptz,
      ADD COLUMN health_history_reviewed_by uuid,
      ADD CONSTRAINT visits_health_history_version_check
        CHECK (health_history_version IS NULL OR health_history_version > 0),
      ADD CONSTRAINT visits_health_history_reviewer_fk
        FOREIGN KEY (clinic_id, health_history_reviewed_by)
        REFERENCES users(clinic_id, id) ON DELETE RESTRICT;

    ALTER TABLE services
      ADD COLUMN default_duration_minutes integer,
      ADD CONSTRAINT services_default_duration_check
        CHECK (default_duration_minutes IS NULL OR default_duration_minutes BETWEEN 1 AND 720);

    ALTER TABLE expenses ALTER COLUMN description DROP NOT NULL;
    ALTER TABLE expenses ALTER COLUMN paid_to DROP NOT NULL;
  `);

  const permission = await knex("permissions").select("id").where({ code: "cash_day.open" }).first();
  const receptionRoles = await knex("roles").select("id", "clinic_id").where({ code: "RECEPTION" });
  if (permission && receptionRoles.length) {
    await knex("role_permissions").insert(receptionRoles.map((role) => ({
      clinic_id: role.clinic_id,
      role_id: role.id,
      permission_id: permission.id,
    }))).onConflict(["role_id", "permission_id"]).ignore();
  }
};

exports.down = async function down(knex) {
  const permission = await knex("permissions").select("id").where({ code: "cash_day.open" }).first();
  const receptionRoleIds = (await knex("roles").select("id").where({ code: "RECEPTION" })).map((role) => role.id);
  if (permission && receptionRoleIds.length) {
    await knex("role_permissions").where({ permission_id: permission.id }).whereIn("role_id", receptionRoleIds).delete();
  }
  await knex("expenses").whereNull("description").update({ description: "غير محدد" });
  await knex("expenses").whereNull("paid_to").update({ paid_to: "غير محدد" });
  await knex.raw(`
    ALTER TABLE expenses ALTER COLUMN description SET NOT NULL;
    ALTER TABLE expenses ALTER COLUMN paid_to SET NOT NULL;
    ALTER TABLE services DROP CONSTRAINT services_default_duration_check;
    ALTER TABLE services DROP COLUMN default_duration_minutes;
    ALTER TABLE visits DROP CONSTRAINT visits_health_history_reviewer_fk;
    ALTER TABLE visits DROP CONSTRAINT visits_health_history_version_check;
    ALTER TABLE visits DROP COLUMN health_history_reviewed_by;
    ALTER TABLE visits DROP COLUMN health_history_reviewed_at;
    ALTER TABLE visits DROP COLUMN health_history_version;
  `);
};
