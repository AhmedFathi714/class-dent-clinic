const fs = require("node:fs");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { Client } = require("pg");
const developmentConfig = require("../knexfile");

const DATABASE_NAME = "class_dent_v1_human_uat";
const BACKEND_ENV = path.resolve(".env.uat.local");
const FRONTEND_ENV = path.resolve("../frontend/.env.uat.local");
const STORAGE_ROOT = path.resolve(".private-storage/human-uat");

function localHost(value) {
  return ["localhost", "127.0.0.1", "::1"].includes(String(value || "").toLowerCase());
}

function secret(bytes = 32) {
  return randomBytes(bytes).toString("base64url");
}

function line(key, value) {
  return `${key}=${String(value).replaceAll("\n", "")}`;
}

async function main() {
  if (process.env.NODE_ENV !== "development") throw new Error("UAT preparation must start from the local Development configuration");
  if (!localHost(developmentConfig.connection.host)) throw new Error("UAT preparation requires localhost PostgreSQL");
  if (fs.existsSync(BACKEND_ENV) || fs.existsSync(FRONTEND_ENV)) throw new Error("UAT environment files already exist; refusing to overwrite credentials");

  const admin = new Client({ ...developmentConfig.connection, database: process.env.DB_MAINTENANCE_NAME || "postgres" });
  await admin.connect();
  try {
    const existing = await admin.query("select 1 from pg_database where datname = $1", [DATABASE_NAME]);
    if (existing.rowCount) throw new Error("Persistent UAT database already exists; refusing to overwrite it");
    await admin.query(`CREATE DATABASE "${DATABASE_NAME}"`);
  } finally {
    await admin.end();
  }

  fs.mkdirSync(STORAGE_ROOT, { recursive: true, mode: 0o700 });
  const shared = [
    line("DB_HOST", developmentConfig.connection.host),
    line("DB_PORT", developmentConfig.connection.port),
    line("DB_USER", developmentConfig.connection.user),
    line("DB_PASSWORD", developmentConfig.connection.password || ""),
    line("DB_NAME", DATABASE_NAME),
  ];
  const backend = [
    "NODE_ENV=uat",
    "PORT=3108",
    "TRUST_PROXY=false",
    ...shared,
    "DB_POOL_MIN=1",
    "DB_POOL_MAX=5",
    "ALLOW_TEST_DB_RESET=false",
    "TEST_DATABASE_NAME=",
    line("JWT_ACCESS_SECRET", secret()),
    line("JWT_REFRESH_SECRET", secret()),
    "JWT_ACCESS_TTL=15m",
    "JWT_REFRESH_TTL_DAYS=7",
    "BCRYPT_SALT_ROUNDS=10",
    "AUTH_APP_URL=http://127.0.0.1:5188",
    "SMTP_HOST=",
    "SMTP_USER=",
    "SMTP_PASSWORD=",
    line("DEV_OWNER_PASSWORD", secret(18)),
    line("DEV_RECEPTION_PASSWORD", secret(18)),
    line("DEV_TEAM_PASSWORD", secret(18)),
    line("PRIVATE_STORAGE_ROOT", STORAGE_ROOT),
    "PAYMENT_GATEWAY_ENABLED=false",
    "PAYMENT_GATEWAY_PROVIDER=",
    "PAYMENT_GATEWAY_RETURN_ORIGIN=",
    "",
  ].join("\n");
  const frontend = [
    "VITE_API_PROXY_TARGET=http://127.0.0.1:3108",
    "VITE_ENVIRONMENT_LABEL=بيئة UAT محلية — بيانات تجريبية فقط",
    "",
  ].join("\n");
  fs.writeFileSync(BACKEND_ENV, backend, { mode: 0o600, flag: "wx" });
  fs.writeFileSync(FRONTEND_ENV, frontend, { mode: 0o600, flag: "wx" });
  console.log(`PERSISTENT_UAT_PREPARED database=${DATABASE_NAME} backendPort=3108 frontendPort=5188`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
