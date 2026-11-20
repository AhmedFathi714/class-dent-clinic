require("dotenv").config();

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomBytes, randomUUID } = require("node:crypto");
const { spawn } = require("node:child_process");
const knexFactory = require("knex");
const { Client } = require("pg");
const baseConfig = require("../knexfile");
const { assertSafeTestDatabase } = require("./test-database-guard");
const { createSmtpCaptureServer } = require("./smtp-capture-server");

const backendRoot = path.resolve(__dirname, "..");
const frontendRoot = path.resolve(backendRoot, "../frontend");
const apiPort = 3321;
const webPort = 4182;
const viteCli = path.join(frontendRoot, "node_modules/vite/bin/vite.js");
const tsxCli = path.join(backendRoot, "node_modules/tsx/dist/cli.mjs");
const playwrightCli = path.join(frontendRoot, "node_modules/@playwright/test/cli.js");

function quoteIdentifier(value) {
  return `"${value.replaceAll('"', '""')}"`;
}

function start(command, args, options) {
  const child = spawn(command, args, { ...options, stdio: "inherit" });
  child.once("error", (error) => { throw error; });
  return child;
}

function run(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = start(command, args, options);
    child.once("exit", (code) => code === 0 ? resolve() : reject(new Error(`${command} exited with code ${code}`)));
  });
}

async function stop(child) {
  if (!child || child.exitCode !== null) return;
  child.kill("SIGTERM");
  await new Promise((resolve) => {
    child.once("exit", resolve);
    setTimeout(resolve, 3_000);
  });
  if (child.exitCode === null) child.kill("SIGKILL");
}

async function waitFor(url) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function main() {
  if (process.env.NODE_ENV === "production") throw new Error("Onboarding gate cannot run in production");
  if (process.env.ALLOW_TEST_DB_RESET !== "true") throw new Error("Set ALLOW_TEST_DB_RESET=true to run the isolated onboarding gate");

  const databaseName = `class_dent_onboarding_${Date.now()}_${randomBytes(4).toString("hex")}_test`;
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "class-dent-onboarding-"));
  const mailRoot = path.join(temporaryRoot, "mail");
  const capture = createSmtpCaptureServer({ messageDirectory: mailRoot });
  const captureAddress = await capture.listen();
  const environment = {
    ...process.env,
    NODE_ENV: "test",
    RUN_DB_INTEGRATION: "true",
    ALLOW_TEST_DB_RESET: "true",
    DB_NAME: databaseName,
    TEST_DATABASE_NAME: databaseName,
    PORT: String(apiPort),
    JWT_ACCESS_SECRET: randomBytes(48).toString("hex"),
    JWT_REFRESH_SECRET: randomBytes(48).toString("hex"),
    JWT_ACCESS_TTL: "15m",
    JWT_REFRESH_TTL_DAYS: "7",
    DEV_OWNER_PASSWORD: "SyntheticOwnerPassword1!",
    DEV_RECEPTION_PASSWORD: "SyntheticReceptionPassword1!",
    DEV_TEAM_PASSWORD: "SyntheticTeamPassword1!",
    SMTP_HOST: "127.0.0.1",
    SMTP_PORT: String(captureAddress.port),
    SMTP_SECURE: "false",
    SMTP_REQUIRE_TLS: "false",
    SMTP_TLS_REJECT_UNAUTHORIZED: "true",
    SMTP_FROM: "Class Dent Synthetic <noreply@example.invalid>",
    AUTH_APP_URL: `http://127.0.0.1:${webPort}`,
    FULLSTACK_STAFF_ONBOARDING: "true",
    FULLSTACK_BASE_URL: `http://127.0.0.1:${webPort}`,
    FULLSTACK_MAIL_CAPTURE_ROOT: mailRoot,
  };
  assertSafeTestDatabase(environment);

  const admin = new Client({ ...baseConfig.connection, database: process.env.DB_MAINTENANCE_NAME || "postgres" });
  let database;
  let backend;
  let frontend;
  let created = false;
  try {
    await admin.connect();
    await admin.query(`CREATE DATABASE ${quoteIdentifier(databaseName)}`);
    created = true;
    database = knexFactory({
      ...baseConfig,
      connection: { ...baseConfig.connection, database: databaseName },
      pool: { min: 0, max: 4 },
    });
    await database.migrate.latest();
    Object.assign(process.env, environment);
    await database.seed.run();

    const clinic = await database("clinics").select("id").where({ code: "CLASS_DENT" }).first();
    const branchA = await database("branches").select("id", "name").where({ clinic_id: clinic.id, code: "MAIN" }).first();
    const [branchB] = await database("branches").insert({
      id: randomUUID(),
      clinic_id: clinic.id,
      code: "ONBOARDING_BRANCH_B",
      name: "فرع ب التجريبي",
      is_active: true,
    }).returning(["id", "name"]);
    const owner = await database('users').where({ clinic_id: clinic.id, username: 'owner' }).first('id');
    const ownerEmployee = await database('employees').where({ clinic_id: clinic.id, user_id: owner.id }).first('id');
    await database('user_branches').insert({ clinic_id: clinic.id, user_id: owner.id, branch_id: branchB.id });
    await database('employee_branches').insert({ clinic_id: clinic.id, employee_id: ownerEmployee.id, branch_id: branchB.id });
    const browserEnvironment = {
      ...environment,
      FULLSTACK_ONBOARDING_FIXTURE: JSON.stringify({ branchA, branchB }),
      ONBOARDING_EVIDENCE_DIR: path.join(temporaryRoot, 'browser-output'),
    };

    frontend = start(process.execPath, [viteCli, "--host", "127.0.0.1", "--port", String(webPort)], {
      cwd: frontendRoot,
      env: {
        ...browserEnvironment,
        VITE_API_PROXY_TARGET: `http://127.0.0.1:${apiPort}`,
        VITE_ENVIRONMENT_LABEL: "بيئة اختبار Onboarding معزولة — بيانات صناعية",
      },
    });
    backend = start(process.execPath, [tsxCli, "src/server.ts"], { cwd: backendRoot, env: browserEnvironment });
    await Promise.all([
      waitFor(`http://127.0.0.1:${apiPort}/api/health/ready`),
      waitFor(`http://127.0.0.1:${webPort}/login`),
    ]);
    await run(process.execPath, [playwrightCli, "test", "--config=playwright.staff-onboarding.config.ts"], {
      cwd: frontendRoot,
      env: browserEnvironment,
    });
  } finally {
    await stop(backend);
    await stop(frontend);
    if (database) await database.destroy();
    if (created) {
      await admin.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()", [databaseName]);
      await admin.query(`DROP DATABASE ${quoteIdentifier(databaseName)}`);
    }
    await admin.end().catch(() => undefined);
    await capture.close();
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Isolated onboarding gate failed");
  process.exitCode = 1;
});
