require("dotenv").config();

const { randomBytes } = require("node:crypto");
const { spawn } = require("node:child_process");
const path = require("node:path");
const knexFactory = require("knex");
const { Client } = require("pg");
const baseConfig = require("../knexfile");
const { assertSafeTestDatabase } = require("./test-database-guard");

function quoteIdentifier(value) {
  return `"${value.replaceAll('"', '""')}"`;
}

function runSuite(environment) {
  const vitestCli = path.join(path.dirname(require.resolve("vitest/package.json")), "vitest.mjs");
  const targetIndex = process.argv.indexOf("--target");
  const explicitTarget = targetIndex >= 0 ? process.argv[targetIndex + 1] : undefined;
  if (targetIndex >= 0 && (!explicitTarget || explicitTarget.startsWith("-"))) {
    throw new Error("--target requires a repository-relative Vitest target");
  }
  const testTargets = explicitTarget
    ? [explicitTarget]
    : process.argv.includes("--all")
      ? ["--dir", "src"]
      : ["src/modules/journey/journey.integration.test.ts", "src/modules/finance/treatment-billing/treatment-billing.integration.test.ts", "src/modules/inventory/inventory.integration.test.ts"];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [vitestCli, "run", "--no-file-parallelism", ...testTargets], {
      cwd: path.resolve(__dirname, ".."),
      env: environment,
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("exit", (code) => code === 0 ? resolve() : reject(new Error(`Isolated PostgreSQL suite exited with code ${code}`)));
  });
}

async function main() {
  if (process.env.NODE_ENV === "production") throw new Error("Isolated tests cannot run in production");
  if (process.env.ALLOW_TEST_DB_RESET !== "true") throw new Error("Set ALLOW_TEST_DB_RESET=true to create and drop an isolated test database");

  const databaseName = `class_dent_${Date.now()}_${randomBytes(4).toString("hex")}_test`;
  const testEnvironment = {
    ...process.env,
    NODE_ENV: "test",
    RUN_DB_INTEGRATION: "true",
    ALLOW_TEST_DB_RESET: "true",
    DB_NAME: databaseName,
    TEST_DATABASE_NAME: databaseName,
    JWT_ACCESS_SECRET: randomBytes(48).toString("hex"),
    JWT_REFRESH_SECRET: randomBytes(48).toString("hex"),
    DEV_OWNER_PASSWORD: "SyntheticOwnerPassword1!",
    DEV_RECEPTION_PASSWORD: "SyntheticReceptionPassword1!",
    DEV_TEAM_PASSWORD: "SyntheticTeamPassword1!",
  };
  assertSafeTestDatabase(testEnvironment);

  const admin = new Client({ ...baseConfig.connection, database: process.env.DB_MAINTENANCE_NAME || "postgres" });
  let testDb;
  let created = false;
  try {
    await admin.connect();
    await admin.query(`CREATE DATABASE ${quoteIdentifier(databaseName)}`);
    created = true;
    testDb = knexFactory({ ...baseConfig, connection: { ...baseConfig.connection, database: databaseName }, pool: { min: 0, max: 4 } });
    await testDb.migrate.latest();
    Object.assign(process.env, testEnvironment);
    await testDb.seed.run();
    await testDb.destroy();
    testDb = undefined;
    await runSuite(testEnvironment);
  } finally {
    if (testDb) await testDb.destroy();
    if (created) {
      await admin.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()", [databaseName]);
      await admin.query(`DROP DATABASE ${quoteIdentifier(databaseName)}`);
    }
    await admin.end().catch(() => undefined);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Isolated PostgreSQL test failed");
  process.exitCode = 1;
});
