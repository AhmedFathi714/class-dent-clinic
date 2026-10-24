const fs = require("node:fs");
const { spawn } = require("node:child_process");
const { Client } = require("pg");
const config = require("../knexfile");

function assertSafeInputs(backupFile, databaseName) {
  const host = String(config.connection.host || "").toLowerCase();
  if (process.env.NODE_ENV !== "development") throw new Error("Restore rehearsal requires NODE_ENV=development");
  if (!["localhost", "127.0.0.1", "::1"].includes(host)) throw new Error("Restore rehearsal requires localhost PostgreSQL");
  if (!databaseName.endsWith("_rehearsal") || !/^[a-z0-9_]+$/.test(databaseName)) throw new Error("Rehearsal DB name must be safe and end in _rehearsal");
  if (!fs.realpathSync(backupFile).startsWith(fs.realpathSync(".db-backups") + "/")) throw new Error("Backup must be inside .db-backups");
}

function quoteIdentifier(value) {
  return `"${value.replaceAll('"', '""')}"`;
}

function findPgRestore() {
  const candidates = [process.env.PG_RESTORE_PATH, "/Library/PostgreSQL/18/bin/pg_restore", "/opt/homebrew/bin/pg_restore", "/usr/local/bin/pg_restore", "pg_restore"].filter(Boolean);
  return candidates.find((candidate) => candidate === "pg_restore" || fs.existsSync(candidate));
}

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: { ...process.env, PGPASSWORD: String(config.connection.password || "") }, stdio: ["ignore", "ignore", "pipe"] });
    let errorOutput = "";
    child.stderr.on("data", (chunk) => { errorOutput += String(chunk); });
    child.once("error", reject);
    child.once("exit", (code) => code === 0 ? resolve() : reject(new Error(`pg_restore exited with code ${code}: ${errorOutput.trim()}`)));
  });
}

async function main() {
  const backupFile = process.env.BACKUP_FILE;
  const databaseName = process.env.REHEARSAL_DB_NAME;
  if (!backupFile || !databaseName) throw new Error("BACKUP_FILE and REHEARSAL_DB_NAME are required");
  assertSafeInputs(backupFile, databaseName);
  const pgRestore = findPgRestore();
  if (!pgRestore) throw new Error("pg_restore was not found");
  const admin = new Client({ ...config.connection, database: process.env.DB_MAINTENANCE_NAME || "postgres" });
  await admin.connect();
  try {
    const existing = await admin.query("select 1 from pg_database where datname = $1", [databaseName]);
    if (existing.rowCount) throw new Error("Rehearsal database already exists; refusing to overwrite it");
    await admin.query(`CREATE DATABASE ${quoteIdentifier(databaseName)}`);
  } finally {
    await admin.end();
  }
  try {
    await run(pgRestore, ["--host", String(config.connection.host), "--port", String(config.connection.port), "--username", String(config.connection.user), "--dbname", databaseName, "--no-owner", "--no-privileges", backupFile]);
    console.log(`RESTORE_REHEARSAL_OK database=${databaseName}`);
  } catch (error) {
    console.error(`RESTORE_REHEARSAL_FAILED database=${databaseName}`);
    throw error;
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
