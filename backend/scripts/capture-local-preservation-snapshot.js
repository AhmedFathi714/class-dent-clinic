const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const knexFactory = require("knex");
const config = require("../knexfile");

const TABLES = [
  "patients", "appointments", "appointment_history", "appointment_communications",
  "visits", "visit_service_lines", "treatment_plans", "treatment_plan_items",
  "treatment_plan_revisions", "orthodontic_cases", "orthodontic_follow_up_notes",
  "orthodontic_note_addenda", "patient_health_intakes", "patient_medical_safety",
  "patient_medical_safety_history", "patient_attachments",
  "charges", "payments", "payment_allocations", "payment_reversals", "expenses",
  "expense_reversals", "cash_movements", "cash_movement_reversals", "cash_days",
  "cash_day_events", "financial_adjustments", "refunds", "refund_allocations",
  "patient_credits", "patient_credit_balances", "patient_credit_applications",
  "patient_credit_application_allocations", "patient_credit_refunds",
  "finance_approval_requests", "orthodontic_financial_agreements",
  "orthodontic_agreement_versions", "orthodontic_agreement_scope_items",
  "orthodontic_agreement_covered_services", "orthodontic_agreement_obligations",
  "orthodontic_due_date_amendments", "employee_compensation_adjustments",
];

const OMITTED_COLUMNS = {
  visits: [
    "completion_type", "interruption_reason", "interrupted_at", "interrupted_by",
    "case_context_reviewed_at", "case_context_reviewed_by", "reviewed_case_id",
    "reviewed_case_version", "reviewed_plan_id", "reviewed_plan_version",
    "case_context_visit_version",
  ],
  cash_movements: ["reference_number"],
};

function assertLocalTarget() {
  const host = String(config.connection.host || "").toLowerCase();
  const database = String(config.connection.database || "").toLowerCase();
  if (!["localhost", "127.0.0.1", "::1"].includes(host)) throw new Error("Snapshot requires a localhost DB_HOST");
  if (/prod|production|shared/.test(database)) throw new Error("Snapshot refuses a production/shared-looking database name");
  if (!["development", "uat"].includes(String(process.env.NODE_ENV))) throw new Error("Snapshot requires NODE_ENV=development or uat");
}

function identifier(value) {
  if (!/^[a-z][a-z0-9_]*$/.test(value)) throw new Error("Unsafe SQL identifier");
  return `"${value}"`;
}

async function tableFingerprint(db, table) {
  const exists = await db.schema.hasTable(table);
  if (!exists) return { exists: false, count: 0, hash: null };
  const omitted = OMITTED_COLUMNS[table] || [];
  const projection = omitted.reduce((sql, column) => `${sql} - '${column}'`, "to_jsonb(row_value)");
  const result = await db.raw(`
    SELECT count(*)::integer AS count,
      coalesce(md5(string_agg(row_hash, '' ORDER BY row_hash)), md5('')) AS hash
    FROM (
      SELECT md5((${projection})::text) AS row_hash
      FROM ${identifier(table)} AS row_value
    ) fingerprint_rows
  `);
  return { exists: true, count: result.rows[0].count, hash: result.rows[0].hash };
}

async function main() {
  assertLocalTarget();
  const label = String(process.env.SNAPSHOT_LABEL || "snapshot").replace(/[^a-zA-Z0-9_-]/g, "-");
  const db = knexFactory(config);
  try {
    const identity = await db.raw("select current_database() as database, inet_server_addr()::text as address, inet_server_port() as port");
    const tables = {};
    for (const table of TABLES) tables[table] = await tableFingerprint(db, table);
    const migrations = await db("knex_migrations").select("name").orderBy("id");
    const completedVisits = await db("visits").where({ status: "COMPLETED" }).count({ count: "id" }).first();
    const fileNumbers = await db.raw(`
      SELECT count(file_number)::integer AS count,
        coalesce(md5(string_agg(md5(id::text || ':' || file_number), '' ORDER BY id::text)), md5('')) AS hash
      FROM patients
    `);
    const payload = {
      capturedAt: new Date().toISOString(),
      target: identity.rows[0],
      migrations: migrations.map((row) => row.name),
      expectedCompletedVisitBackfillCount: Number(completedVisits?.count || 0),
      officialFileNumbers: fileNumbers.rows[0],
      tables,
    };
    const directory = path.resolve(__dirname, "../.db-backups");
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const output = path.join(directory, `preservation-${label}.json`);
    fs.writeFileSync(output, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
    const digest = crypto.createHash("sha256").update(JSON.stringify(payload.tables)).digest("hex");
    console.log(`PRESERVATION_SNAPSHOT_OK file=${output} tables=${Object.keys(tables).length} digest=${digest}`);
  } finally {
    await db.destroy();
  }
}

main().catch((error) => {
  console.error(`PRESERVATION_SNAPSHOT_FAILED: ${error.message}`);
  process.exitCode = 1;
});
