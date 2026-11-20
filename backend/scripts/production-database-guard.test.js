const assert = require('node:assert/strict');
const { test } = require('node:test');

const validEnvironment = () => ({
  NODE_ENV: 'production',
  CLASS_DENT_ENVIRONMENT: 'production',
  CLASS_DENT_OPERATOR_ACTION: 'INITIALIZE',
  CLASS_DENT_PRODUCTION_DATABASE: 'class_dent_production',
  CLASS_DENT_PRODUCTION_DATABASE_USER: 'classdent_operator',
  DB_HOST: '127.0.0.1',
  DB_PORT: '5432',
  DB_NAME: 'class_dent_production',
  DB_USER: 'classdent_operator',
});

test('production operator requires exact environment, action, database and local PostgreSQL', () => {
  const { assertProductionOperatorEnvironment } = require('./production-database-guard');
  assert.equal(assertProductionOperatorEnvironment(validEnvironment(), 'INITIALIZE'), 'class_dent_production');
  assert.throws(() => assertProductionOperatorEnvironment({ ...validEnvironment(), NODE_ENV: 'development' }, 'INITIALIZE'), /NODE_ENV/);
  assert.throws(() => assertProductionOperatorEnvironment({ ...validEnvironment(), CLASS_DENT_OPERATOR_ACTION: 'BOOTSTRAP_OWNER' }, 'INITIALIZE'), /action/i);
  assert.throws(() => assertProductionOperatorEnvironment({ ...validEnvironment(), DB_NAME: 'other' }, 'INITIALIZE'), /database/i);
  assert.throws(() => assertProductionOperatorEnvironment({ ...validEnvironment(), DB_HOST: '10.0.0.8' }, 'INITIALIZE'), /local/i);
  assert.throws(() => assertProductionOperatorEnvironment({ ...validEnvironment(), DB_NAME: 'class_dent_v1_human_uat', CLASS_DENT_PRODUCTION_DATABASE: 'class_dent_v1_human_uat' }, 'INITIALIZE'), /protected/i);
  assert.throws(() => assertProductionOperatorEnvironment({ ...validEnvironment(), ALLOW_TEST_DB_RESET: 'true' }, 'INITIALIZE'), /test/i);
});

test('production operator verifies the live connected database, user and server address', async () => {
  const { assertProductionDatabaseTarget } = require('./production-database-guard');
  const environment = validEnvironment();
  let query = '';
  const matching = { raw: async (sql) => { query = sql; return { rows: [{ name: environment.DB_NAME, user_name: environment.DB_USER, server_address: '127.0.0.1', server_port: 5432 }] }; } };
  await assert.doesNotReject(() => assertProductionDatabaseTarget(matching, environment, 'INITIALIZE'));
  assert.match(query, /host\(inet_server_addr\(\)\)/);
  for (const row of [
    { name: 'wrong', user_name: environment.DB_USER, server_address: '127.0.0.1', server_port: 5432 },
    { name: environment.DB_NAME, user_name: 'wrong', server_address: '127.0.0.1', server_port: 5432 },
    { name: environment.DB_NAME, user_name: environment.DB_USER, server_address: '198.51.100.8', server_port: 5432 },
  ]) {
    await assert.rejects(() => assertProductionDatabaseTarget({ raw: async () => ({ rows: [row] }) }, environment, 'INITIALIZE'), /connected|local/i);
  }
});

test('production migration is restricted to a brand-new empty public schema', () => {
  const { assertPristineProductionSchema } = require('./production-release-operator');
  assert.doesNotThrow(() => assertPristineProductionSchema([]));
  assert.throws(() => assertPristineProductionSchema(['knex_migrations']), /brand-new empty/i);
  assert.throws(() => assertPristineProductionSchema(['patients']), /brand-new empty/i);
});
