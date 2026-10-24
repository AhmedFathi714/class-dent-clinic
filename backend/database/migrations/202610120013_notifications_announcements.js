const permissions = ["notifications.view", "announcements.send"];
const mappings = { OWNER: permissions, RECEPTION: ["notifications.view"], CALL_CENTER: ["notifications.view"], DOCTOR: ["notifications.view"] };

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    CREATE TABLE management_announcements (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), clinic_id uuid NOT NULL, sender_user_id uuid NOT NULL,
      title varchar(160) NOT NULL, body text NOT NULL, target_type varchar(20) NOT NULL,
      target_role varchar(40), target_branch_id uuid, target_user_id uuid,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT management_announcements_sender_fk FOREIGN KEY (clinic_id, sender_user_id) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT management_announcements_branch_fk FOREIGN KEY (clinic_id, target_branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT management_announcements_user_fk FOREIGN KEY (clinic_id, target_user_id) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT management_announcements_clinic_id_unique UNIQUE (clinic_id, id),
      CONSTRAINT management_announcements_target_type_check CHECK (target_type IN ('ALL','ROLE','BRANCH','USER')),
      CONSTRAINT management_announcements_target_check CHECK (
        (target_type = 'ALL' AND target_role IS NULL AND target_branch_id IS NULL AND target_user_id IS NULL)
        OR (target_type = 'ROLE' AND target_role IS NOT NULL AND target_branch_id IS NULL AND target_user_id IS NULL)
        OR (target_type = 'BRANCH' AND target_role IS NULL AND target_branch_id IS NOT NULL AND target_user_id IS NULL)
        OR (target_type = 'USER' AND target_role IS NULL AND target_branch_id IS NULL AND target_user_id IS NOT NULL)
      )
    );
    CREATE INDEX management_announcements_feed_idx ON management_announcements (clinic_id, created_at DESC);

    CREATE TABLE announcement_reads (
      clinic_id uuid NOT NULL, announcement_id uuid NOT NULL, user_id uuid NOT NULL, read_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (announcement_id, user_id),
      CONSTRAINT announcement_reads_announcement_fk FOREIGN KEY (clinic_id, announcement_id) REFERENCES management_announcements(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT announcement_reads_user_fk FOREIGN KEY (clinic_id, user_id) REFERENCES users(clinic_id, id) ON DELETE RESTRICT
    );
    CREATE INDEX announcement_reads_user_idx ON announcement_reads (clinic_id, user_id, read_at DESC);
  `);
  for (const code of permissions) await knex("permissions").insert({ id: knex.raw("gen_random_uuid()"), code, description: code, is_active: true }).onConflict("code").merge({ description: code, is_active: true });
  const [roles, rows] = await Promise.all([knex("roles").select("id", "clinic_id", "code").whereIn("code", Object.keys(mappings)), knex("permissions").select("id", "code").whereIn("code", permissions)]);
  const ids = Object.fromEntries(rows.map((row) => [row.code, row.id]));
  const assignments = roles.flatMap((role) => mappings[role.code].map((code) => ({ clinic_id: role.clinic_id, role_id: role.id, permission_id: ids[code] })));
  if (assignments.length) await knex("role_permissions").insert(assignments).onConflict(["role_id", "permission_id"]).ignore();
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  const ids = (await knex("permissions").select("id").whereIn("code", permissions)).map((row) => row.id);
  if (ids.length) { await knex("role_permissions").whereIn("permission_id", ids).delete(); await knex("permissions").whereIn("id", ids).delete(); }
  await knex.schema.dropTable("announcement_reads");
  await knex.schema.dropTable("management_announcements");
};
