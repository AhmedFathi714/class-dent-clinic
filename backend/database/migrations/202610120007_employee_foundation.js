const employeePermissions = [
  "employees.view",
  "employees.create",
  "employees.update",
  "employees.deactivate",
  "employees.reactivate",
];

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  await knex.raw(`
    CREATE TABLE employees (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL,
      user_id uuid,
      full_name varchar(200) NOT NULL,
      phone varchar(50),
      date_of_birth date,
      hire_date date,
      job_title varchar(160),
      department varchar(160),
      employment_status varchar(20) NOT NULL DEFAULT 'ACTIVE',
      version integer NOT NULL DEFAULT 1,
      created_by uuid,
      updated_by uuid,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT employees_clinic_fk
        FOREIGN KEY (clinic_id) REFERENCES clinics(id) ON DELETE RESTRICT,
      CONSTRAINT employees_user_fk
        FOREIGN KEY (clinic_id, user_id) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT employees_created_by_fk
        FOREIGN KEY (clinic_id, created_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT employees_updated_by_fk
        FOREIGN KEY (clinic_id, updated_by) REFERENCES users(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT employees_user_unique UNIQUE (user_id),
      CONSTRAINT employees_clinic_id_unique UNIQUE (clinic_id, id),
      CONSTRAINT employees_status_check CHECK (employment_status IN ('ACTIVE', 'INACTIVE')),
      CONSTRAINT employees_version_check CHECK (version > 0)
    );

    CREATE TABLE employee_branches (
      clinic_id uuid NOT NULL,
      employee_id uuid NOT NULL,
      branch_id uuid NOT NULL,
      assigned_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT employee_branches_pkey PRIMARY KEY (employee_id, branch_id),
      CONSTRAINT employee_branches_employee_fk
        FOREIGN KEY (clinic_id, employee_id) REFERENCES employees(clinic_id, id) ON DELETE RESTRICT,
      CONSTRAINT employee_branches_branch_fk
        FOREIGN KEY (clinic_id, branch_id) REFERENCES branches(clinic_id, id) ON DELETE RESTRICT
    );

    CREATE INDEX employees_clinic_status_idx ON employees (clinic_id, employment_status);
    CREATE INDEX employees_clinic_department_idx ON employees (clinic_id, department);
    CREATE INDEX employees_clinic_name_idx ON employees (clinic_id, full_name);
    CREATE INDEX employee_branches_branch_idx ON employee_branches (branch_id);

    CREATE TRIGGER employees_set_updated_at
      BEFORE UPDATE ON employees
      FOR EACH ROW EXECUTE FUNCTION set_updated_at();
  `);

  await knex.raw(`
    INSERT INTO employees (
      id, clinic_id, user_id, full_name, phone, employment_status,
      version, created_at, updated_at
    )
    SELECT
      gen_random_uuid(), clinic_id, id, display_name, phone, 'ACTIVE',
      1, now(), now()
    FROM users
  `);

  await knex.raw(`
    INSERT INTO employee_branches (clinic_id, employee_id, branch_id, assigned_at)
    SELECT employees.clinic_id, employees.id, user_branches.branch_id, user_branches.assigned_at
    FROM user_branches
    JOIN employees ON employees.user_id = user_branches.user_id
  `);

  for (const code of employeePermissions) {
    await knex("permissions")
      .insert({ id: knex.raw("gen_random_uuid()"), code, description: code, is_active: true })
      .onConflict("code")
      .merge({ description: code, is_active: true });
  }

  const [owners, permissions] = await Promise.all([
    knex("roles").select("id", "clinic_id").where({ code: "OWNER" }),
    knex("permissions").select("id", "code").whereIn("code", employeePermissions),
  ]);
  const permissionIdByCode = Object.fromEntries(permissions.map((permission) => [permission.code, permission.id]));
  const assignments = owners.flatMap((role) => employeePermissions.map((code) => ({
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
  const permissionIds = await knex("permissions").select("id").whereIn("code", employeePermissions);
  if (permissionIds.length > 0) {
    await knex("role_permissions").whereIn("permission_id", permissionIds.map((row) => row.id)).delete();
    await knex("permissions").whereIn("id", permissionIds.map((row) => row.id)).delete();
  }
  await knex.schema.dropTable("employee_branches");
  await knex.schema.dropTable("employees");
};
