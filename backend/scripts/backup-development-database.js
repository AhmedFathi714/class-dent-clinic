const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const baseConfig = require("../knexfile");

function assertSafeEnvironment() {
  const host = String(baseConfig.connection.host || "").toLowerCase();
  const database = String(baseConfig.connection.database || "").toLowerCase();
  if (process.env.NODE_ENV !== "development") throw new Error("Database backup requires NODE_ENV=development");
  if (!["localhost", "127.0.0.1", "::1"].includes(host)) throw new Error("Database backup requires a localhost DB_HOST");
  if (/prod|production|shared/.test(database)) throw new Error("Database backup refuses a production/shared-looking database name");
  if (process.env.ALLOW_LOCAL_DB_BACKUP !== "true") throw new Error("Set ALLOW_LOCAL_DB_BACKUP=true to create a local backup");
}

function findPgDump() {
  const candidates = [
    process.env.PG_DUMP_PATH,
    "/Library/PostgreSQL/18/bin/pg_dump",
    "/opt/homebrew/bin/pg_dump",
    "/usr/local/bin/pg_dump",
    "pg_dump",
  ].filter(Boolean);
  return candidates.find((candidate) => candidate === "pg_dump" || fs.existsSync(candidate));
}

function run(command, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: ["ignore", "ignore", "pipe"] });
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`pg_dump exited with code ${code}`));
    });
  });
}

async function main() {
  assertSafeEnvironment();
  const pgDump = findPgDump();
  if (!pgDump) throw new Error("pg_dump was not found; no database write is allowed without a verified backup");

  const backupDirectory = path.resolve(__dirname, "../.db-backups");
  fs.mkdirSync(backupDirectory, { recursive: true, mode: 0o700 });
  const timestamp = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
  const backupFile = path.join(backupDirectory, `development-${timestamp}.dump`);
  const args = [
    "--host", String(baseConfig.connection.host),
    "--port", String(baseConfig.connection.port),
    "--username", String(baseConfig.connection.user),
    "--dbname", String(baseConfig.connection.database),
    "--format", "custom",
    "--file", backupFile,
    "--no-password",
  ];
  await run(pgDump, args, { ...process.env, PGPASSWORD: String(baseConfig.connection.password || "") });

  const stat = fs.statSync(backupFile);
  if (!stat.isFile() || stat.size === 0) throw new Error("Database backup is missing or empty");
  console.log(`BACKUP_OK file=${backupFile} bytes=${stat.size}`);
}

main().catch((error) => {
  console.error(`BACKUP_FAILED: ${error.message}`);
  process.exitCode = 1;
});
