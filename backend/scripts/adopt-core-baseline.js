const fs = require("node:fs");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const knexFactory = require("knex");
const { Client } = require("pg");
const baseConfig = require("../knexfile");
const {
  assertEquivalentRelevantSchema,
  readRelevantSchemaMetadata,
} = require("./verify-fresh-database");

const baselineName = "202610090001_create_core_foundation.js";
const expectedAuthHistory = [
  "202610100001_create_auth_foundation.js",
  "202610110001_remove_legacy_refresh_token_hash.js",
  "202610110002_complete_auth_lifecycle.js",
  "202610110003_auth_security_audit.js",
  "202610110004_session_device_metadata.js",
];
const understoodPatientMigrations = new Set([
  "202610120001_patient_core.js",
  "202610120002_patient_permissions.js",
  "202610120003_patient_contract_patch.js",
  "202610120004_reconcile_patient_phone_widths.js",
  "202610120005_remove_legacy_patient_phone_index.js",
  "202610120006_make_user_email_globally_unique.js",
]);
const coreTables = [
  "clinics",
  "branches",
  "users",
  "roles",
  "permissions",
  "user_roles",
  "role_permissions",
  "user_branches",
  "audit_logs",
];

function quoteIdentifier(value) {
  return `"${value.replaceAll('"', '""')}"`;
}

function environmentReasons() {
  const reasons = [];
  const host = String(baseConfig.connection.host || "").toLowerCase();
  const database = String(baseConfig.connection.database || "").toLowerCase();
  if (process.env.NODE_ENV !== "development") reasons.push("NODE_ENV must be development");
  if (!["localhost", "127.0.0.1", "::1"].includes(host)) reasons.push("DB_HOST must resolve through an explicitly configured localhost value");
  if (/prod|production|shared/.test(database)) reasons.push("Database name looks like production/shared");
  if (process.env.ALLOW_BASELINE_ADOPTION !== "true") reasons.push("ALLOW_BASELINE_ADOPTION=true is required");
  return reasons;
}

function verifyBackup() {
  const backupPath = process.env.BASELINE_BACKUP_FILE;
  if (!backupPath) throw new Error("BASELINE_BACKUP_FILE is required for apply mode");
  const resolved = path.resolve(backupPath);
  const backupRoot = path.resolve(__dirname, "../.db-backups");
  if (!resolved.startsWith(`${backupRoot}${path.sep}`)) throw new Error("Backup must be inside backend/.db-backups");
  const stat = fs.statSync(resolved);
  if (!stat.isFile() || stat.size === 0) throw new Error("Backup file is missing or empty");
}

async function buildReferenceSchema() {
  const databaseName = `class_dent_adoption_check_${Date.now()}_${randomBytes(4).toString("hex")}`;
  const admin = new Client({ ...baseConfig.connection, database: process.env.DB_MAINTENANCE_NAME || "postgres" });
  let referenceDb;
  let created = false;
  try {
    await admin.connect();
    await admin.query(`CREATE DATABASE ${quoteIdentifier(databaseName)}`);
    created = true;
    referenceDb = knexFactory({ ...baseConfig, connection: { ...baseConfig.connection, database: databaseName } });
    for (const name of [baselineName, ...expectedAuthHistory]) {
      await referenceDb.migrate.up({ name });
    }
    return await readRelevantSchemaMetadata(referenceDb, coreTables);
  } finally {
    if (referenceDb) await referenceDb.destroy();
    if (created) await admin.query(`DROP DATABASE ${quoteIdentifier(databaseName)}`);
    await admin.end().catch(() => undefined);
  }
}

async function preflight(db) {
  const reasons = environmentReasons();
  const migrationDirectory = path.resolve(__dirname, "../database/migrations");
  const baselinePath = path.join(migrationDirectory, baselineName);
  if (!fs.existsSync(baselinePath)) reasons.push("Baseline migration file is missing");

  const history = await db("knex_migrations").select("name", "batch").orderBy("id");
  if (history.some((row) => row.name === baselineName)) reasons.push("Baseline is already recorded");
  for (const name of expectedAuthHistory) {
    if (!history.some((row) => row.name === name)) reasons.push(`Expected Auth migration is missing from history: ${name}`);
  }
  const unknownPatientHistory = history
    .map((row) => row.name)
    .filter((name) => name.startsWith("20261012") && !understoodPatientMigrations.has(name));
  if (unknownPatientHistory.length > 0) reasons.push(`Unknown Patient migration history: ${unknownPatientHistory.join(", ")}`);

  const existingTables = await db("information_schema.tables")
    .pluck("table_name")
    .where({ table_schema: "public" })
    .whereIn("table_name", coreTables);
  const missingTables = coreTables.filter((table) => !existingTables.includes(table));
  if (missingTables.length > 0) reasons.push(`Missing core tables: ${missingTables.join(", ")}`);

  const knexColumns = await db("information_schema.columns")
    .select("column_name", "data_type", "is_nullable")
    .where({ table_schema: "public", table_name: "knex_migrations" })
    .orderBy("ordinal_position");
  const expectedKnexColumns = [
    { column_name: "id", data_type: "integer", is_nullable: "NO" },
    { column_name: "name", data_type: "character varying", is_nullable: "YES" },
    { column_name: "batch", data_type: "integer", is_nullable: "YES" },
    { column_name: "migration_time", data_type: "timestamp with time zone", is_nullable: "YES" },
  ];
  if (JSON.stringify(knexColumns) !== JSON.stringify(expectedKnexColumns)) reasons.push("knex_migrations schema is unexpected");

  const migrationFiles = fs.readdirSync(migrationDirectory).filter((file) => file.endsWith(".js")).sort();
  const applied = new Set(history.map((row) => row.name));
  const unknownPendingBeforeBaseline = migrationFiles.filter((file) => file < baselineName && !applied.has(file));
  if (unknownPendingBeforeBaseline.length > 0) reasons.push(`Unknown pending migration before baseline: ${unknownPendingBeforeBaseline.join(", ")}`);

  if (reasons.length === 0) {
    const [currentMetadata, referenceMetadata] = await Promise.all([
      readRelevantSchemaMetadata(db, coreTables),
      buildReferenceSchema(),
    ]);
    try {
      assertEquivalentRelevantSchema(currentMetadata, referenceMetadata);
    } catch (error) {
      reasons.push(error.message);
    }
  }

  const batches = history.map((row) => Number(row.batch));
  const minimumBatch = Math.min(...batches);
  const baselineBatch = minimumBatch - 1;
  if (!Number.isInteger(baselineBatch) || baselineBatch < 0) reasons.push("Cannot derive a safe historical batch before the current minimum batch");

  return { reasons, baselineBatch };
}

async function main() {
  const db = knexFactory(baseConfig);
  try {
    const result = await preflight(db);
    if (result.reasons.length > 0) {
      console.log("NOT SAFE TO ADOPT");
      for (const reason of result.reasons) console.log(`- ${reason}`);
      process.exitCode = 1;
      return;
    }

    console.log(`SAFE TO ADOPT baseline_batch=${result.baselineBatch}`);
    if (process.env.APPLY_BASELINE_ADOPTION !== "true") {
      console.log("DRY RUN ONLY");
      return;
    }

    verifyBackup();
    await db.transaction(async (transaction) => {
      await transaction.raw("LOCK TABLE knex_migrations IN EXCLUSIVE MODE");
      const existing = await transaction("knex_migrations").where({ name: baselineName }).first();
      if (existing) throw new Error("Baseline was recorded concurrently; no write performed");
      await transaction("knex_migrations").insert({
        name: baselineName,
        batch: result.baselineBatch,
        migration_time: new Date(),
      });
    });
    console.log(`BASELINE_ADOPTED batch=${result.baselineBatch}`);
  } finally {
    await db.destroy();
  }
}

main().catch((error) => {
  console.error(`BASELINE_ADOPTION_FAILED: ${error.message}`);
  process.exitCode = 1;
});
