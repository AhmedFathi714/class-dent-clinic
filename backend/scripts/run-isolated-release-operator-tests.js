require('dotenv').config();

const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');
const knexFactory = require('knex');
const { Client } = require('pg');
const baseConfig = require('../knexfile');
const { assertSafeTestDatabase } = require('./test-database-guard');

function quoteIdentifier(value) { return `"${value.replaceAll('"', '""')}"`; }
function run(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', (code) => code === 0 ? resolve() : reject(new Error(`${command} exited with code ${code}`)));
  });
}

async function isolatedNodeTest(admin, testFile, flag) {
  const databaseName = `class_dent_release_operator_${Date.now()}_${randomBytes(4).toString('hex')}_test`;
  const environment = {
    ...process.env,
    NODE_ENV: 'test',
    CLASS_DENT_ENVIRONMENT: 'test',
    ALLOW_TEST_DB_RESET: 'true',
    RUN_DB_INTEGRATION: 'true',
    DB_NAME: databaseName,
    TEST_DATABASE_NAME: databaseName,
    [flag]: 'true',
  };
  assertSafeTestDatabase(environment);
  let database;
  try {
    await admin.query(`CREATE DATABASE ${quoteIdentifier(databaseName)}`);
    database = knexFactory({ ...baseConfig, connection: { ...baseConfig.connection, database: databaseName }, pool: { min: 0, max: 4 } });
    await database.migrate.latest();
    await database.destroy();
    database = undefined;
    await run(process.execPath, ['--test', testFile], { cwd: path.resolve(__dirname, '..'), env: environment });
  } finally {
    if (database) await database.destroy();
    await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()', [databaseName]);
    await admin.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(databaseName)}`);
  }
}

async function main() {
  if (process.env.NODE_ENV === 'production' || process.env.ALLOW_TEST_DB_RESET !== 'true') {
    throw new Error('Explicit isolated test authorization is required');
  }
  const admin = new Client({ ...baseConfig.connection, database: process.env.DB_MAINTENANCE_NAME || 'postgres' });
  try {
    await admin.connect();
    await isolatedNodeTest(admin, 'scripts/clean-release.test.js', 'RUN_CLEAN_RELEASE_INTEGRATION');
    await isolatedNodeTest(admin, 'scripts/bootstrap-first-owner.test.js', 'RUN_BOOTSTRAP_INTEGRATION');
    await isolatedNodeTest(admin, 'scripts/recover-first-owner.test.js', 'RUN_BOOTSTRAP_INTEGRATION');
  } finally {
    await admin.end().catch(() => undefined);
  }
}

main().catch(() => {
  console.error('Isolated release operator tests failed without printing database credentials or generated owner secrets.');
  process.exitCode = 1;
});
