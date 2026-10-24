/**
 * Canonical schema that predates the Auth lifecycle migrations.
 *
 * Knex runs each migration once and records it in knex_migrations, so this
 * migration intentionally expects an empty database and does not mask schema
 * drift with IF NOT EXISTS guards.
 *
 * @param {import('knex').Knex} knex
 */
exports.up = async function up(knex) {
  await knex.raw(`
    CREATE OR REPLACE FUNCTION set_updated_at()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    BEGIN
      NEW.updated_at = NOW();
      RETURN NEW;
    END;
    $$;

    CREATE TABLE clinics (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name varchar(160) NOT NULL,
      code varchar(50) NOT NULL,
      timezone varchar(64) NOT NULL DEFAULT 'Africa/Cairo',
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT clinics_code_key UNIQUE (code)
    );

    CREATE TABLE branches (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      name varchar(160) NOT NULL,
      code varchar(50) NOT NULL,
      phone varchar(30),
      address_text text,
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT branches_clinic_fk
        FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE RESTRICT,
      CONSTRAINT branches_clinic_code_unique UNIQUE (clinic_id, code),
      CONSTRAINT branches_clinic_id_unique UNIQUE (clinic_id, id)
    );

    CREATE TABLE permissions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      code varchar(120) NOT NULL,
      description text,
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT permissions_code_key UNIQUE (code)
    );

    CREATE TABLE roles (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      code varchar(80) NOT NULL,
      name varchar(120) NOT NULL,
      description text,
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT roles_clinic_fk
        FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE RESTRICT,
      CONSTRAINT roles_clinic_code_unique UNIQUE (clinic_id, code),
      CONSTRAINT roles_clinic_id_unique UNIQUE (clinic_id, id)
    );

    CREATE TABLE users (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      username varchar(80) NOT NULL,
      display_name varchar(160) NOT NULL,
      email varchar(255),
      phone varchar(30),
      password_hash varchar(255) NOT NULL,
      status varchar(20) NOT NULL DEFAULT 'active',
      last_login_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT users_clinic_fk
        FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE RESTRICT,
      CONSTRAINT users_clinic_username_unique UNIQUE (clinic_id, username),
      CONSTRAINT users_clinic_id_unique UNIQUE (clinic_id, id),
      CONSTRAINT users_status_check CHECK (status IN ('active', 'inactive', 'locked'))
    );

    CREATE UNIQUE INDEX users_clinic_email_unique_idx
      ON users (clinic_id, lower(email))
      WHERE email IS NOT NULL;

    CREATE TABLE user_roles (
      clinic_id uuid NOT NULL,
      user_id uuid NOT NULL,
      role_id uuid NOT NULL,
      assigned_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT user_roles_pkey PRIMARY KEY (user_id, role_id),
      CONSTRAINT user_roles_user_fk
        FOREIGN KEY (clinic_id, user_id) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT user_roles_role_fk
        FOREIGN KEY (clinic_id, role_id) REFERENCES roles(clinic_id, id) ON DELETE RESTRICT
    );

    CREATE TABLE role_permissions (
      clinic_id uuid NOT NULL,
      role_id uuid NOT NULL,
      permission_id uuid NOT NULL,
      assigned_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT role_permissions_pkey PRIMARY KEY (role_id, permission_id),
      CONSTRAINT role_permissions_role_fk
        FOREIGN KEY (clinic_id, role_id) REFERENCES roles(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT role_permissions_permission_fk
        FOREIGN KEY (permission_id) REFERENCES permissions(id) ON DELETE RESTRICT
    );

    CREATE TABLE user_branches (
      clinic_id uuid NOT NULL,
      user_id uuid NOT NULL,
      branch_id uuid NOT NULL,
      assigned_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT user_branches_pkey PRIMARY KEY (user_id, branch_id),
      CONSTRAINT user_branches_user_fk
        FOREIGN KEY (clinic_id, user_id) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT user_branches_branch_fk
        FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT
    );

    CREATE TABLE audit_logs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      branch_id uuid,
      actor_user_id uuid,
      action varchar(120) NOT NULL,
      entity_type varchar(120) NOT NULL,
      entity_id uuid,
      reason text,
      metadata jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT audit_logs_clinic_fk
        FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE RESTRICT,
      CONSTRAINT audit_logs_branch_fk
        FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT audit_logs_actor_fk
        FOREIGN KEY (clinic_id, actor_user_id) REFERENCES users(clinic_id, id) ON DELETE RESTRICT
    );

    CREATE INDEX branches_clinic_active_idx ON branches (clinic_id, is_active);
    CREATE INDEX roles_clinic_active_idx ON roles (clinic_id, is_active);
    CREATE INDEX users_clinic_status_idx ON users (clinic_id, status);
    CREATE INDEX user_roles_role_idx ON user_roles (role_id);
    CREATE INDEX role_permissions_permission_idx ON role_permissions (permission_id);
    CREATE INDEX user_branches_branch_idx ON user_branches (branch_id);
    CREATE INDEX audit_logs_clinic_created_idx ON audit_logs (clinic_id, created_at);
    CREATE INDEX audit_logs_branch_created_idx ON audit_logs (branch_id, created_at);
    CREATE INDEX audit_logs_actor_created_idx ON audit_logs (actor_user_id, created_at);
    CREATE INDEX audit_logs_entity_idx ON audit_logs (entity_type, entity_id);

    CREATE TRIGGER clinics_set_updated_at
      BEFORE UPDATE ON clinics
      FOR EACH ROW EXECUTE FUNCTION set_updated_at();
    CREATE TRIGGER branches_set_updated_at
      BEFORE UPDATE ON branches
      FOR EACH ROW EXECUTE FUNCTION set_updated_at();
    CREATE TRIGGER permissions_set_updated_at
      BEFORE UPDATE ON permissions
      FOR EACH ROW EXECUTE FUNCTION set_updated_at();
    CREATE TRIGGER roles_set_updated_at
      BEFORE UPDATE ON roles
      FOR EACH ROW EXECUTE FUNCTION set_updated_at();
    CREATE TRIGGER users_set_updated_at
      BEFORE UPDATE ON users
      FOR EACH ROW EXECUTE FUNCTION set_updated_at();
  `);
};

/**
 * This rollback is only for disposable development/test databases. It avoids
 * CASCADE so unexpected downstream dependencies stop the rollback safely.
 *
 * @param {import('knex').Knex} knex
 */
exports.down = async function down(knex) {
  await knex.schema.dropTable("audit_logs");
  await knex.schema.dropTable("user_branches");
  await knex.schema.dropTable("role_permissions");
  await knex.schema.dropTable("user_roles");
  await knex.schema.dropTable("users");
  await knex.schema.dropTable("roles");
  await knex.schema.dropTable("permissions");
  await knex.schema.dropTable("branches");
  await knex.schema.dropTable("clinics");
  await knex.raw("DROP FUNCTION set_updated_at()");
};
