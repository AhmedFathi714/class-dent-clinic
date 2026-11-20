require('dotenv').config();

const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');
const knexFactory = require('knex');
const { Client } = require('pg');
const baseConfig = require('../knexfile');
const { assertSafeTestDatabase } = require('./test-database-guard');

const migrationDirectory = path.resolve(__dirname, '../database/migrations');
const migration90 = '202611200001_global_username_uniqueness.js';

function quoteIdentifier(value) { return `"${value.replaceAll('"', '""')}"`; }
function migrationSource() {
  const names = fs.readdirSync(migrationDirectory).filter((name) => name.endsWith('.js') && name !== migration90).sort();
  if (names.length !== 89) throw new Error(`Expected exactly 89 preserved migrations before username uniqueness, found ${names.length}`);
  return {
    getMigrations: async () => names,
    getMigrationName: (name) => name,
    getMigration: (name) => require(path.join(migrationDirectory, name)),
  };
}
function runTest(environment) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--test', 'scripts/username-uniqueness-migration.test.js'], {
      cwd: path.resolve(__dirname, '..'), env: environment, stdio: 'inherit',
    });
    child.once('error', reject);
    child.once('exit', (code) => code === 0 ? resolve() : reject(new Error(`Username migration ${environment.USERNAME_MIGRATION_SCENARIO} scenario exited with ${code}`)));
  });
}
async function scenario(admin, base, name) {
  const databaseName = `class_dent_username_${name.toLowerCase()}_${Date.now()}_${randomBytes(4).toString('hex')}_test`;
  const environment = {
    ...process.env,
    NODE_ENV: 'test', RUN_DB_INTEGRATION: 'true', ALLOW_TEST_DB_RESET: 'true',
    RUN_USERNAME_UNIQUENESS_MIGRATION: 'true', USERNAME_MIGRATION_SCENARIO: name,
    DB_NAME: databaseName, TEST_DATABASE_NAME: databaseName,
  };
  assertSafeTestDatabase(environment);
  let database;
  try {
    await admin.query(`CREATE DATABASE ${quoteIdentifier(databaseName)}`);
    database = knexFactory({ ...baseConfig, connection: { ...base, database: databaseName }, pool: { min: 0, max: 2 } });
    await database.migrate.latest({ migrationSource: migrationSource() });
    await database.destroy();
    database = undefined;
    await runTest(environment);
  } finally {
    if (database) await database.destroy();
    await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()', [databaseName]);
    await admin.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(databaseName)}`);
  }
}
async function main() {
  if (process.env.NODE_ENV === 'production' || process.env.ALLOW_TEST_DB_RESET !== 'true') throw new Error('Explicit isolated test authorization is required');
  const base = baseConfig.connection;
  const admin = new Client({ ...base, database: process.env.DB_MAINTENANCE_NAME || 'postgres' });
  try {
    await admin.connect();
    await scenario(admin, base, 'CLEAN');
    await scenario(admin, base, 'COLLISION');
  } finally { await admin.end().catch(() => undefined); }
}
main().catch((error) => { console.error(error instanceof Error ? error.message : 'Username uniqueness migration gate failed'); process.exitCode = 1; });
