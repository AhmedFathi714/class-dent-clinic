const { randomBytes } = require("node:crypto");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const knexFactory = require("knex");
const { Client } = require("pg");
const baseConfig = require("../knexfile");

const requiredTables = [
  "clinics",
  "branches",
  "users",
  "roles",
  "permissions",
  "user_roles",
  "role_permissions",
  "user_branches",
  "auth_sessions",
  "auth_invitations",
  "password_reset_tokens",
  "auth_rate_limits",
  "security_audit_events",
  "patients",
  "patient_file_counters",
  "audit_logs",
  "employees",
  "employee_branches",
  "doctor_profiles",
  "services",
  "restoration_material_rate_versions",
  "service_restoration_configs",
  "clinic_pricing_defaults",
  "catalog_import_items",
  "clinic_booking_window_versions",
  "doctor_schedule_versions",
  "doctor_weekly_intervals",
  "doctor_schedule_exceptions",
  "appointments",
  "appointment_history",
  "visits",
  "visit_service_lines",
  "charges",
  "payments",
  "payment_reversals",
  "expenses",
  "expense_reversals",
  "cash_movements",
  "cash_movement_reversals",
  "cash_days",
  "cash_day_events",
  "payment_allocations",
  "financial_adjustments",
  "refunds",
  "refund_allocations",
  "patient_credits",
  "treatment_plans",
  "treatment_plan_items",
  "follow_up_tasks",
  "contact_attempts",
  "expense_categories",
  "management_announcements",
  "announcement_reads",
  "system_notification_reads",
  "inventory_items",
  "inventory_balances",
  "stock_movements",
  "inventory_counts",
  "suppliers",
  "supplier_invoices",
  "supplier_payments",
  "appointment_communications",
  "employee_compensation",
  "goods_receipts",
  "goods_receipt_items",
  "patient_medical_safety",
  "patient_medical_safety_history",
  "patient_health_intakes",
  "dental_chart_events",
  "reception_handoffs",
  "finance_approval_requests",
  "employee_compensation_adjustments",
  "orthodontic_cases",
  "orthodontic_diagnostic_requests",
  "orthodontic_diagnostic_results",
  "orthodontic_diagnostic_reviews",
  "orthodontic_case_proposals",
  "orthodontic_follow_up_notes",
  "orthodontic_note_addenda",
  "patient_credit_applications",
  "patient_credit_application_allocations",
  "patient_credit_refunds",
  "patient_attachments",
  "clinical_visit_addenda",
  "finance_external_reference_corrections",
  "review_invitation_jobs",
  "operational_task_snoozes",
  "outbound_message_jobs",
  "patient_communication_preferences",
  "outbound_message_events",
  "appointment_waitlist_requests",
  "appointment_waitlist_contact_history",
  "laboratory_work_orders",
  "laboratory_work_order_events",
  "patient_action_links",
  "patient_action_link_events",
  "patient_action_link_submissions",
  "patient_initial_examinations",
  "orthodontic_obligation_due_events",
  "treatment_billing_units",
  "treatment_payment_terms",
  "clinical_executions",
  "treatment_slot_exceptions",
  "inventory_supply_requests",
  "inventory_supply_lines",
  "inventory_supply_operations",
  "inventory_supply_movements",
  "announcement_recipients",
  "secure_form_drafts",
];

const schemaComparisonTables = requiredTables;

function quoteIdentifier(value) {
  return `"${value.replaceAll('"', '""')}"`;
}

async function readRelevantSchemaMetadata(db, tables = schemaComparisonTables) {
  const columns = await db("information_schema.columns")
    .select(
      "table_name",
      "column_name",
      "data_type",
      "udt_name",
      "character_maximum_length",
      "is_nullable",
      "column_default",
    )
    .where({ table_schema: "public" })
    .whereIn("table_name", tables)
    .orderBy(["table_name", "ordinal_position"]);
  const constraints = await db.raw(`
    SELECT c.relname AS table_name, con.conname, con.contype,
           pg_get_constraintdef(con.oid, true) AS definition
    FROM pg_constraint con
    JOIN pg_class c ON c.oid = con.conrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = ANY(?)
    ORDER BY c.relname, con.conname
  `, [tables]);
  const indexes = await db("pg_indexes")
    .select("tablename", "indexname", "indexdef")
    .where({ schemaname: "public" })
    .whereIn("tablename", tables)
    .orderBy(["tablename", "indexname"]);
  const triggers = await db("information_schema.triggers")
    .select("event_object_table", "trigger_name", "action_timing", "event_manipulation", "action_statement")
    .where({ trigger_schema: "public" })
    .whereIn("event_object_table", tables)
    .orderBy(["event_object_table", "trigger_name", "event_manipulation"]);

  return {
    columns,
    constraints: constraints.rows,
    indexes,
    triggers,
  };
}

function normalizeSchemaMetadata(metadata) {
  return {
    columns: metadata.columns.map((column) => ({
      ...column,
      column_default: ["now()", "CURRENT_TIMESTAMP"].includes(column.column_default)
        ? "CURRENT_TIMESTAMP"
        : column.column_default,
    })),
    constraints: metadata.constraints.map(({ conname: _name, ...constraint }) => constraint),
    indexes: metadata.indexes,
    triggers: metadata.triggers.map(({ trigger_name: _name, ...trigger }) => trigger),
  };
}

function assertEquivalentRelevantSchema(current, fresh) {
  const normalizedCurrent = normalizeSchemaMetadata(current);
  const normalizedFresh = normalizeSchemaMetadata(fresh);
  const differences = [];
  for (const category of Object.keys(normalizedCurrent)) {
    const currentRows = new Set(normalizedCurrent[category].map((row) => JSON.stringify(row)));
    const freshRows = new Set(normalizedFresh[category].map((row) => JSON.stringify(row)));
    let onlyCurrent = [...currentRows].filter((row) => !freshRows.has(row));
    const onlyFresh = [...freshRows].filter((row) => !currentRows.has(row));
    if (category === "indexes") {
      const knownLegacy = onlyCurrent.filter((row) => JSON.parse(row).indexname === "patients_clinic_phone_idx");
      if (knownLegacy.length > 0) {
        console.warn("Known legacy index drift: patients_clinic_phone_idx exists until its cleanup migration is applied.");
        onlyCurrent = onlyCurrent.filter((row) => JSON.parse(row).indexname !== "patients_clinic_phone_idx");
      }
    }
    if (onlyCurrent.length > 0 || onlyFresh.length > 0) {
      differences.push(`${category}: current-only=${onlyCurrent.join(" | ") || "none"}; fresh-only=${onlyFresh.join(" | ") || "none"}`);
    }
  }
  if (differences.length > 0) {
    throw new Error(`Relevant schema differs from the current database:\n${differences.join("\n")}`);
  }
}

function runDatabaseTests(databaseName, seedCredentials) {
  const path = require("node:path");
  const vitestCli = path.join(path.dirname(require.resolve("vitest/package.json")), "vitest.mjs");
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        vitestCli,
        "run",
        "--no-file-parallelism",
        "src/modules/auth/auth.integration.test.ts",
        "src/modules/patients/patient.integration.test.ts",
        "src/modules/employees/employee.integration.test.ts",
        "src/modules/doctors-services/core-phase-02.integration.test.ts",
        "src/modules/schedules/schedule.integration.test.ts",
        "src/modules/journey/journey.integration.test.ts",
        "src/modules/finance/finance.integration.test.ts",
        "src/modules/notifications/notification.integration.test.ts",
        "src/modules/inventory/inventory.integration.test.ts",
        "src/modules/suppliers/supplier.integration.test.ts",
        "src/modules/settings/settings.integration.test.ts",
        "src/modules/reports/report.integration.test.ts",
        "src/modules/compensation/compensation.integration.test.ts",
        "src/modules/operations/connected-operations.integration.test.ts",
      ],
      {
        cwd: path.resolve(__dirname, ".."),
        env: { ...process.env, ...seedCredentials, NODE_ENV: "test", DB_NAME: databaseName, TEST_DATABASE_NAME: databaseName, RUN_DB_INTEGRATION: "true", ALLOW_TEST_DB_RESET: "true" },
        stdio: "inherit",
      },
    );
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Database integration tests exited with code ${code}`));
    });
  });
}

async function verifyFreshDatabase() {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Fresh database verification must not run in production");
  }
  if (process.env.ALLOW_DISPOSABLE_DB_VERIFICATION !== "true") {
    throw new Error("Set ALLOW_DISPOSABLE_DB_VERIFICATION=true to create and remove a disposable database");
  }

  const databaseName = `class_dent_verify_${Date.now()}_${randomBytes(4).toString("hex")}_test`;
  const maintenanceDatabase = process.env.DB_MAINTENANCE_NAME || "postgres";
  const admin = new Client({
    ...baseConfig.connection,
    database: maintenanceDatabase,
  });
  let verificationDb;
  let currentDb;
  let databaseCreated = false;

  try {
    await admin.connect();
    await admin.query(`CREATE DATABASE ${quoteIdentifier(databaseName)}`);
    databaseCreated = true;

    verificationDb = knexFactory({
      ...baseConfig,
      connection: {
        ...baseConfig.connection,
        database: databaseName,
      },
    });

    const migrationNames = fs.readdirSync(path.resolve(__dirname, "../database/migrations"))
      .filter((name) => name.endsWith(".js"))
      .sort();
    const preEmployeeMigration = "202610120006_make_user_email_globally_unique.js";
    const preEmployeeIndex = migrationNames.indexOf(preEmployeeMigration);
    if (preEmployeeIndex === -1) throw new Error(`Missing migration ${preEmployeeMigration}`);
    for (const migrationName of migrationNames.slice(0, preEmployeeIndex + 1)) {
      await verificationDb.migrate.up({ name: migrationName });
    }
    const backfillClinicId = "10000000-0000-4000-8000-000000000001";
    const backfillBranchId = "10000000-0000-4000-8000-000000000002";
    const backfillUserId = "10000000-0000-4000-8000-000000000003";
    await verificationDb("clinics").insert({ id: backfillClinicId, name: "Backfill Fixture", code: "BACKFILL_FIXTURE" });
    await verificationDb("branches").insert({ id: backfillBranchId, clinic_id: backfillClinicId, name: "Fixture Branch", code: "FIXTURE" });
    await verificationDb("users").insert({
      id: backfillUserId,
      clinic_id: backfillClinicId,
      username: "backfill.fixture",
      email: "backfill.fixture@example.invalid",
      display_name: "Backfill Fixture",
      phone: "01000000000",
      password_hash: null,
      status: "INVITED",
    });
    await verificationDb("user_branches").insert({ clinic_id: backfillClinicId, user_id: backfillUserId, branch_id: backfillBranchId });
    await verificationDb.migrate.latest();
    const backfilledEmployee = await verificationDb("employees").select("id", "employment_status").where({ user_id: backfillUserId }).first();
    if (!backfilledEmployee || backfilledEmployee.employment_status !== "ACTIVE") {
      throw new Error("Employee migration did not backfill an existing user as ACTIVE");
    }
    const backfilledBranch = await verificationDb("employee_branches")
      .where({ employee_id: backfilledEmployee.id, branch_id: backfillBranchId }).first();
    if (!backfilledBranch) throw new Error("Employee migration did not backfill legacy work branches");
    await verificationDb("employee_branches").where({ employee_id: backfilledEmployee.id }).delete();
    await verificationDb("employees").where({ id: backfilledEmployee.id }).delete();
    await verificationDb("user_branches").where({ user_id: backfillUserId }).delete();
    const backfillRoleIds = await verificationDb("roles")
      .where({ clinic_id: backfillClinicId })
      .pluck("id");
    if (backfillRoleIds.length) {
      await verificationDb("role_permissions").whereIn("role_id", backfillRoleIds).delete();
      await verificationDb("user_roles").whereIn("role_id", backfillRoleIds).delete();
      await verificationDb("roles").whereIn("id", backfillRoleIds).delete();
    }
    await verificationDb("users").where({ id: backfillUserId }).delete();
    await verificationDb("expense_categories").where({ clinic_id: backfillClinicId }).delete();
    await verificationDb("services").where({ clinic_id: backfillClinicId }).delete();
    await verificationDb("branches").where({ id: backfillBranchId }).delete();
    await verificationDb("clinics").where({ id: backfillClinicId }).delete();

    const previousSeedEnvironment = {
      DEV_OWNER_PASSWORD: process.env.DEV_OWNER_PASSWORD,
      DEV_RECEPTION_PASSWORD: process.env.DEV_RECEPTION_PASSWORD,
      DEV_TEAM_PASSWORD: process.env.DEV_TEAM_PASSWORD,
    };
    const ephemeralPassword = randomBytes(24).toString("base64url");
    process.env.DEV_OWNER_PASSWORD = ephemeralPassword;
    process.env.DEV_RECEPTION_PASSWORD = ephemeralPassword;
    process.env.DEV_TEAM_PASSWORD = ephemeralPassword;
    try {
      await verificationDb.seed.run();
    } finally {
      for (const [key, value] of Object.entries(previousSeedEnvironment)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }

    const seededClinic = await verificationDb("clinics").select("id").where({ code: "CLASS_DENT" }).first();
    const seededBranch = await verificationDb("branches").select("name").where({ clinic_id: seededClinic.id, code: "MAIN" }).first();
    if (seededBranch?.name !== "فيصل") throw new Error("Development seed did not preserve the approved Faisal branch name");
    const seededOwnerBeforeRerun = await verificationDb("users")
      .select("password_hash", "status")
      .where({ clinic_id: seededClinic.id, username: "owner" })
      .first();
    await verificationDb.seed.run();
    const seededOwnerAfterRerun = await verificationDb("users")
      .select("password_hash", "status")
      .where({ clinic_id: seededClinic.id, username: "owner" })
      .first();
    if (!seededOwnerBeforeRerun || !seededOwnerAfterRerun
      || seededOwnerBeforeRerun.password_hash !== seededOwnerAfterRerun.password_hash
      || seededOwnerBeforeRerun.status !== seededOwnerAfterRerun.status) {
      throw new Error("Development seed rerun changed an existing account password or status");
    }
    const [{ doctorProfiles }] = await verificationDb("doctor_profiles").count({ doctorProfiles: "id" });
    const [{ seededServices }] = await verificationDb("services").count({ seededServices: "id" });
    const [{ bookingWindows }] = await verificationDb("clinic_booking_window_versions").count({ bookingWindows: "id" });
    const [{ scheduleVersions }] = await verificationDb("doctor_schedule_versions").count({ scheduleVersions: "id" });
    const [{ weeklyIntervals }] = await verificationDb("doctor_weekly_intervals").count({ weeklyIntervals: "id" });
    if (Number(doctorProfiles) !== 4 || Number(seededServices) !== 13 || Number(bookingWindows) !== 1
      || Number(scheduleVersions) !== 3 || Number(weeklyIntervals) !== 6) {
      throw new Error("Development seed rerun created duplicate Doctor, Service, or Schedule records");
    }
    const scheduleRows = await verificationDb("doctor_weekly_intervals")
      .select("users.username", "doctor_weekly_intervals.weekday_iso", "doctor_weekly_intervals.start_minute", "doctor_weekly_intervals.end_minute")
      .select(verificationDb.raw("doctor_schedule_versions.effective_from::text AS effective_from"))
      .join("doctor_schedule_versions", "doctor_schedule_versions.id", "doctor_weekly_intervals.schedule_version_id")
      .join("doctor_profiles", "doctor_profiles.id", "doctor_schedule_versions.doctor_id")
      .join("employees", "employees.id", "doctor_profiles.employee_id")
      .join("users", "users.id", "employees.user_id")
      .where("doctor_weekly_intervals.clinic_id", seededClinic.id)
      .orderBy(["users.username", "doctor_weekly_intervals.weekday_iso"]);
    const actualSchedule = scheduleRows.map((row) => `${row.username}:${row.weekday_iso}:${row.start_minute}:${row.end_minute}:${String(row.effective_from).slice(0, 10)}`);
    const expectedSchedule = [
      "dr.belal:2:960:1320:2026-10-11", "dr.belal:7:960:1320:2026-10-11",
      "dr.safi:1:960:1320:2026-10-11", "dr.safi:4:960:1320:2026-10-11",
      "dr.salma:3:960:1320:2026-10-11", "dr.salma:6:960:1320:2026-10-11",
    ];
    if (actualSchedule.join("|") !== expectedSchedule.join("|")) {
      throw new Error("Development seed did not produce the approved initial Doctor schedules");
    }

    const [{ orphanRoles }] = await verificationDb.raw(`
      SELECT count(*)::int AS "orphanRoles"
      FROM roles AS role
      LEFT JOIN role_permissions AS grant_row ON grant_row.role_id = role.id
      WHERE grant_row.role_id IS NULL
    `).then((result) => result.rows);
    const [{ orphanPermissions }] = await verificationDb.raw(`
      SELECT count(*)::int AS "orphanPermissions"
      FROM permissions AS permission
      LEFT JOIN role_permissions AS grant_row ON grant_row.permission_id = permission.id
      WHERE permission.is_active = true AND grant_row.permission_id IS NULL
    `).then((result) => result.rows);
    const [{ ownerGrantGaps }] = await verificationDb.raw(`
      SELECT count(*)::int AS "ownerGrantGaps"
      FROM roles AS owner_role
      CROSS JOIN permissions AS permission
      LEFT JOIN role_permissions AS grant_row
        ON grant_row.role_id = owner_role.id
       AND grant_row.permission_id = permission.id
      WHERE owner_role.code = 'OWNER'
        AND owner_role.is_active = true
        AND permission.is_active = true
        AND permission.code <> 'finance.viewer.read'
        AND grant_row.role_id IS NULL
    `).then((result) => result.rows);
    if (orphanRoles !== 0 || orphanPermissions !== 0 || ownerGrantGaps !== 0) {
      throw new Error(`Seed authorization catalog is incomplete: orphan roles=${orphanRoles}, orphan permissions=${orphanPermissions}, Owner grant gaps=${ownerGrantGaps}`);
    }

    const rows = await verificationDb("information_schema.tables")
      .select("table_name")
      .where({ table_schema: "public" })
      .whereIn("table_name", requiredTables);
    const found = new Set(rows.map((row) => row.table_name));
    const missing = requiredTables.filter((table) => !found.has(table));
    if (missing.length > 0) {
      throw new Error(`Fresh database is missing required tables: ${missing.join(", ")}`);
    }

    const migrationRows = await verificationDb("knex_migrations").select("name").orderBy("id");
    if (migrationRows.length !== migrationNames.length || migrationRows.at(-1)?.name !== migrationNames.at(-1)) {
      throw new Error(`Fresh database recorded ${migrationRows.length}/${migrationNames.length} migrations`);
    }

    const [{ usersWithoutEmployees }] = await verificationDb.raw(`
      SELECT count(*)::int AS "usersWithoutEmployees"
      FROM users
      LEFT JOIN employees ON employees.user_id = users.id
      WHERE employees.id IS NULL
    `).then((result) => result.rows);
    if (usersWithoutEmployees !== 0) {
      throw new Error(`Fresh seed left ${usersWithoutEmployees} human users without employees`);
    }

    if (process.env.COMPARE_WITH_CURRENT_SCHEMA === "true") {
      currentDb = knexFactory(baseConfig);
      const [currentMetadata, freshMetadata] = await Promise.all([
        readRelevantSchemaMetadata(currentDb),
        readRelevantSchemaMetadata(verificationDb),
      ]);
      assertEquivalentRelevantSchema(currentMetadata, freshMetadata);
      console.log("Relevant schema equivalence passed against the current database.");
    }

    if (process.env.RUN_DATABASE_TESTS === "true") {
      await runDatabaseTests(databaseName, {
        DEV_OWNER_PASSWORD: ephemeralPassword,
        DEV_RECEPTION_PASSWORD: ephemeralPassword,
        DEV_TEAM_PASSWORD: ephemeralPassword,
      });
    }

    console.log(`Fresh database verification passed: ${requiredTables.length} required tables, ${migrationRows.length} migrations through ${migrationRows.at(-1).name}, Employee backfill, repeatable seed, and complete role/permission grants.`);
  } finally {
    if (currentDb) await currentDb.destroy();
    if (verificationDb) await verificationDb.destroy();
    if (databaseCreated) {
      await admin.query(`DROP DATABASE ${quoteIdentifier(databaseName)}`);
    }
    await admin.end().catch(() => undefined);
  }
}

if (require.main === module) {
  verifyFreshDatabase().catch((error) => {
    console.error(`Fresh database verification failed: ${error.message || error.code || error.constraint || error.name}`);
    process.exitCode = 1;
  });
}

module.exports = {
  assertEquivalentRelevantSchema,
  readRelevantSchemaMetadata,
};
