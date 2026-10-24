require('dotenv').config({ quiet: true });
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const knex = require('knex');
const config = require('../knexfile');
const { assertSafeTestDatabase } = require('./test-database-guard');
const { retireLegacyDoctor } = require('../database/fixtures/retire-legacy-doctor');

async function main() {
  const root = path.resolve(__dirname, '../../.uat-evidence/isolated-review-preview');
  const state = JSON.parse(fs.readFileSync(path.join(root, 'state.json')));
  if (!state.syntheticOnly || !/^class_dent_review_\d+_[a-f0-9]{8}_test$/.test(state.database)) throw new Error('Not an isolated review preview');
  const env = { ...process.env, NODE_ENV: 'test', RUN_DB_INTEGRATION: 'true', ALLOW_TEST_DB_RESET: process.env.ALLOW_TEST_DB_RESET, DB_NAME: state.database, TEST_DATABASE_NAME: state.database };
  assertSafeTestDatabase(env);
  Object.assign(process.env, env);
  const db = knex({ ...config, connection: { ...config.connection, database: state.database } });
  try {
    if ((await db.raw('SELECT current_database() AS name')).rows[0].name !== state.database) throw new Error('Database mismatch');
    const clinic = await db('clinics').where({ code: 'CLASS_DENT' }).first();
    const owner = await db('users').where({ clinic_id: clinic.id, username: 'owner' }).first();
    const tables = ['appointments', 'visits', 'visit_service_lines', 'treatment_plans', 'treatment_plan_items', 'charges', 'payments', 'payment_allocations', 'doctor_schedule_versions', 'doctor_weekly_intervals', 'doctor_schedule_exceptions'];
    const digest = rows => createHash('sha256').update(JSON.stringify(rows)).digest('hex');
    const snapshot = async () => Object.fromEntries(await Promise.all(tables.map(async table => [table, digest(await db(table).orderBy('id'))])));
    const before = await snapshot();
    const auditBefore = await db('audit_logs').orderBy('id');
    await retireLegacyDoctor(db, clinic.id, owner.id);
    await retireLegacyDoctor(db, clinic.id, owner.id);
    const after = await snapshot();
    if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error('History preservation failed');
    if (digest(await db('audit_logs').whereIn('id', auditBefore.map(row => row.id)).orderBy('id')) !== digest(auditBefore)) throw new Error('Historical audit changed');
    const statuses = await db('users as u').join('employees as e', 'e.user_id', 'u.id').join('doctor_profiles as d', 'd.employee_id', 'e.id').where({ 'u.clinic_id': clinic.id, 'u.username': 'doctor' }).select('u.status as account', 'e.employment_status as employment', 'd.status as doctor').first();
    const evidence = { database: state.database, migrations: Number((await db('knex_migrations').count('* as total').first()).total), statuses, historyPreserved: true, originalAuditPreserved: true, before, after };
    fs.writeFileSync(path.join(root, 'doctor-retirement-evidence.json'), JSON.stringify(evidence, null, 2), { mode: 0o600 });
    const credentialsPath = path.join(root, 'credentials.local.json');
    const credentials = JSON.parse(fs.readFileSync(credentialsPath));
    credentials.accounts = credentials.accounts.filter(account => account.username !== 'doctor');
    fs.writeFileSync(credentialsPath, JSON.stringify(credentials, null, 2), { mode: 0o600 });
    console.log(JSON.stringify({ database: evidence.database, migrations: evidence.migrations, statuses, historyPreserved: true, originalAuditPreserved: true }));
  } finally { await db.destroy(); }
}
main().catch(() => { console.error('Isolated preview retirement failed; review identity and safety checks.'); process.exitCode = 1; });
