const assert = require('node:assert/strict');
const { test } = require('node:test');
const { validateConfiguration, assertCleanCounts, assertReleaseDatabase, initializeCleanRelease, inspectCleanRelease } = require('./initialize-clean-release');

const configuration = () => ({
  verified: true,
  approvalReference: 'SYNTHETIC-TEST-ONLY',
  clinic: { name: 'Synthetic Test Clinic', code: 'SYNTHETIC_TEST', timezone: 'Africa/Cairo' },
  branches: [{ name: 'Synthetic Test Branch', code: 'SYNTHETIC_BRANCH' }],
});
const environment = () => ({ NODE_ENV: 'test', DB_NAME: 'synthetic_clean_test', TEST_DATABASE_NAME: 'synthetic_clean_test', ALLOW_TEST_DB_RESET: 'true', RUN_DB_INTEGRATION: 'true' });

test('rejects unverified configuration before any database access', () => {
  assert.throws(() => validateConfiguration({ ...configuration(), verified: false }), /verified/);
});
test('rejects duplicate branch codes after normalization', () => {
  const input = configuration();
  input.branches.push({ name: 'Another synthetic branch', code: ' synthetic_branch ' });
  assert.throws(() => validateConfiguration(input), /duplicate/i);
});
test('rejects unknown fields rather than silently accepting staff or pricing', () => {
  assert.throws(() => validateConfiguration({ ...configuration(), staff: [] }), /unsupported/i);
  assert.throws(() => validateConfiguration({ ...configuration(), clinic: { ...configuration().clinic, openingBalance: '1.00' } }), /unsupported/i);
});
test('rejects unknown timezone and missing operational branch input', () => {
  assert.throws(() => validateConfiguration({ ...configuration(), branches: [] }), /branch/i);
  assert.throws(() => validateConfiguration({ ...configuration(), clinic: { ...configuration().clinic, timezone: 'Invented/Timezone' } }), /timezone/i);
});
test('refuses persistent targets even with reset flags', () => {
  assert.throws(() => assertReleaseDatabase({ ...environment(), DB_NAME: 'staff_uat', TEST_DATABASE_NAME: 'staff_uat' }), /test/);
  assert.throws(() => assertReleaseDatabase({ ...environment(), TEST_DATABASE_NAME: 'different_test' }), /match/);
});
test('requires every existing business table to remain empty, including newly added tables', () => {
  assert.throws(() => assertCleanCounts({ patients: 1, users: 0 }, 'launch'), /patients/);
  assert.throws(() => assertCleanCounts({ unexpected_future_business: 1 }, 'launch'), /unexpected_future_business/);
  assert.throws(() => assertCleanCounts({ supplier_payments: 1 }, 'launch'), /supplier_payments/);
  assert.doesNotThrow(() => assertCleanCounts({ clinics: 1, roles: 6, permissions: 120, users: 0, patients: 0 }, 'launch'));
});
test('initialization rejects existing configuration or users and never deletes them', () => {
  assert.throws(() => assertCleanCounts({ users: 1 }, 'initialize'), /users/);
  assert.throws(() => assertCleanCounts({ clinics: 1 }, 'initialize'), /clinics/);
  assert.doesNotThrow(() => assertCleanCounts({ permissions: 100, knex_migrations: 88, knex_migrations_lock: 1, users: 0 }, 'initialize'));
});

test('initializes reference grants atomically with zero staff/business records and refuses rerun', { skip: process.env.RUN_CLEAN_RELEASE_INTEGRATION !== 'true' }, async () => {
  const knex = require('knex');
  assertReleaseDatabase(process.env);
  const db = knex({ client: 'pg', connection: { host: process.env.DB_HOST, port: Number(process.env.DB_PORT), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME } });
  try {
    const result = await initializeCleanRelease(db, configuration(), process.env);
    assert.equal(result.counts.clinics, 1);
    assert.equal(result.counts.branches, 1);
    assert.equal(result.counts.roles, 6);
    assert.equal(result.counts.users, 0);
    assert.equal(result.counts.patients, 0);
    assert.equal(result.counts.crm_leads, 0);
    assert.equal(result.counts.payments, 0);
    assert.equal(result.counts.audit_logs, 1);
    const missingOwnerGrants = await db.raw("SELECT count(*)::int AS gaps FROM roles r CROSS JOIN permissions p LEFT JOIN role_permissions rp ON rp.role_id=r.id AND rp.permission_id=p.id WHERE r.code='OWNER' AND r.is_active=true AND p.is_active=true AND p.code<>'finance.viewer.read' AND rp.role_id IS NULL");
    assert.equal(missingOwnerGrants.rows[0].gaps, 0, 'Owner must receive every active migrated permission except finance viewer');
    const grants = await db('role_permissions as rp').join('roles as r', 'r.id', 'rp.role_id').join('permissions as p', 'p.id', 'rp.permission_id').select('r.code as role', 'p.code as permission');
    assert.ok(grants.some(row => row.role === 'OWNER' && row.permission === 'users.manage'));
    assert.ok(grants.some(row => row.role === 'DOCTOR' && row.permission === 'doctor_schedules.view_own'));
    assert.ok(!grants.some(row => row.role === 'CALL_CENTER' && row.permission === 'patients.view_clinical'));
    assert.ok(!grants.some(row => row.role !== 'OWNER' && row.permission === 'finance_requests.execute'));
    assert.deepEqual(grants.filter(row => row.role === 'FINANCE_VIEWER').map(row => row.permission), ['finance.viewer.read']);
    await assert.rejects(() => initializeCleanRelease(db, configuration(), process.env), /already|nonempty/i);
    const after = await inspectCleanRelease(db);
    assert.deepEqual(after.counts, result.counts);
    await db.schema.createTable('new_business_test_only', table => table.integer('id'));
    await db('new_business_test_only').insert({ id: 1 });
    await assert.rejects(() => inspectCleanRelease(db), /new_business_test_only/);
  } finally { await db.destroy(); }
});
