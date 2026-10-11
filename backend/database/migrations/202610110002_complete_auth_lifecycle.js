/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw("ALTER TABLE users DROP CONSTRAINT IF EXISTS users_status_check");
  await knex("users").update({ status: knex.raw("CASE status WHEN 'active' THEN 'ACTIVE' WHEN 'locked' THEN 'LOCKED' ELSE 'DISABLED' END") });
  await knex.raw("ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL");
  await knex.raw("ALTER TABLE users ALTER COLUMN status SET DEFAULT 'INVITED'");
  await knex.raw("ALTER TABLE users ADD CONSTRAINT users_status_check CHECK (status IN ('INVITED', 'ACTIVE', 'LOCKED', 'DISABLED'))");
  await knex.schema.alterTable("users", (table) => {
    table.integer("failed_login_attempts").notNullable().defaultTo(0);
    table.timestamp("locked_at", { useTz: true }).nullable();
    table.timestamp("password_changed_at", { useTz: true }).nullable();
  });

  await knex.schema.renameTable("refresh_tokens", "auth_sessions");
  await knex.schema.alterTable("auth_sessions", (table) => {
    table.string("revoked_reason", 80).nullable();
    table.index(["user_id", "revoked_at"], "auth_sessions_user_revoked_idx");
  });

  await knex.schema.createTable("auth_invitations", (table) => {
    table.uuid("id").primary().defaultTo(knex.raw("gen_random_uuid()"));
    table.uuid("user_id").notNullable().references("id").inTable("users").onDelete("CASCADE");
    table.uuid("created_by_user_id").nullable().references("id").inTable("users").onDelete("SET NULL");
    table.string("token_hash", 64).notNullable().unique();
    table.timestamp("expires_at", { useTz: true }).notNullable();
    table.timestamp("used_at", { useTz: true }).nullable();
    table.timestamp("created_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.index(["user_id", "expires_at"], "auth_invitations_user_expiry_idx");
  });

  await knex.schema.createTable("password_reset_tokens", (table) => {
    table.uuid("id").primary().defaultTo(knex.raw("gen_random_uuid()"));
    table.uuid("user_id").notNullable().references("id").inTable("users").onDelete("CASCADE");
    table.string("token_hash", 64).notNullable().unique();
    table.timestamp("expires_at", { useTz: true }).notNullable();
    table.timestamp("used_at", { useTz: true }).nullable();
    table.timestamp("created_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.index(["user_id", "expires_at"], "password_reset_user_expiry_idx");
  });

  await knex.schema.createTable("auth_rate_limits", (table) => {
    table.string("action", 80).notNullable();
    table.string("key_hash", 64).notNullable();
    table.integer("attempts").notNullable().defaultTo(0);
    table.timestamp("window_started_at", { useTz: true }).notNullable();
    table.timestamp("window_expires_at", { useTz: true }).notNullable();
    table.timestamp("blocked_until", { useTz: true }).nullable();
    table.primary(["action", "key_hash"]);
    table.index(["window_expires_at"], "auth_rate_limits_expiry_idx");
  });
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists("auth_rate_limits");
  await knex.schema.dropTableIfExists("password_reset_tokens");
  await knex.schema.dropTableIfExists("auth_invitations");
  await knex.schema.alterTable("auth_sessions", (table) => {
    table.dropIndex(["user_id", "revoked_at"], "auth_sessions_user_revoked_idx");
    table.dropColumn("revoked_reason");
  });
  await knex.schema.renameTable("auth_sessions", "refresh_tokens");
  await knex.raw("ALTER TABLE users DROP CONSTRAINT IF EXISTS users_status_check");
  await knex("users").update({ status: knex.raw("CASE status WHEN 'ACTIVE' THEN 'active' WHEN 'LOCKED' THEN 'locked' ELSE 'inactive' END") });
  await knex.raw("UPDATE users SET password_hash = '' WHERE password_hash IS NULL");
  await knex.raw("ALTER TABLE users ALTER COLUMN password_hash SET NOT NULL");
  await knex.raw("ALTER TABLE users ALTER COLUMN status SET DEFAULT 'active'");
  await knex.raw("ALTER TABLE users ADD CONSTRAINT users_status_check CHECK (status IN ('active', 'inactive', 'locked'))");
  await knex.schema.alterTable("users", (table) => {
    table.dropColumn("failed_login_attempts");
    table.dropColumn("locked_at");
    table.dropColumn("password_changed_at");
  });
};
