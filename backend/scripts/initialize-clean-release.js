const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { assertSafeTestDatabase } = require('./test-database-guard');
const { authorizationCatalog } = require('../database/seeds/001_auth_foundation');

const INITIAL_REFERENCE_TABLES = new Set(['permissions', 'knex_migrations', 'knex_migrations_lock']);
// Everything outside this explicit allowlist must be zero, including future tables.
// No opening balances, schedules, catalogs, inventory, suppliers or transactions are imported.
const LAUNCH_REFERENCE_TABLES = new Set([
  ...INITIAL_REFERENCE_TABLES, 'clinics', 'branches', 'roles', 'role_permissions',
  'users', 'user_roles', 'user_branches', 'employees', 'employee_branches', 'doctor_profiles',
  'auth_sessions', 'auth_invitations', 'password_reset_tokens', 'auth_rate_limits',
  'security_audit_events', 'audit_logs',
]);
const REQUIRED_TABLES = ['clinics', 'branches', 'roles', 'permissions', 'users', 'patients', 'crm_leads', 'appointments', 'visits', 'charges', 'payments', 'payment_allocations', 'refunds', 'cash_movements', 'supplier_payments', 'patient_attachments', 'orthodontic_cases'];

function assertReleaseDatabase(environment = process.env) {
  return assertSafeTestDatabase(environment);
}
async function assertConnectedTestDatabase(db, environment = process.env) {
  assertReleaseDatabase(environment);
  const target = await db.raw('SELECT current_database() AS name');
  if (target.rows[0].name !== environment.DB_NAME) throw new Error('Connected database does not match approved test target');
  return environment.DB_NAME;
}
function knownFields(value, fields) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !fields.includes(key))) {
    throw new Error('Unsupported configuration fields or structure');
  }
}
function requiredText(value, maximum, field) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maximum
    || /[\u0000-\u001f\u007f]/u.test(value)) throw new Error(`Invalid ${field}`);
  return value.trim();
}
function configurationCode(value) {
  const code = requiredText(value, 50, 'configuration code').toUpperCase();
  if (!/^[A-Z][A-Z0-9_]*$/.test(code)) throw new Error('Invalid configuration code');
  return code;
}
function validateConfiguration(input) {
  knownFields(input, ['verified', 'approvalReference', 'clinic', 'branches']);
  if (input.verified !== true) throw new Error('Configuration must be explicitly verified');
  const approvalReference = requiredText(input.approvalReference, 120, 'approval reference');
  if (!/^[A-Za-z0-9_./-]+$/.test(approvalReference)) throw new Error('Use an opaque non-personal approval reference');
  knownFields(input.clinic, ['name', 'code', 'timezone']);
  const timezone = requiredText(input.clinic.timezone, 64, 'timezone');
  try { new Intl.DateTimeFormat('en', { timeZone: timezone }); } catch { throw new Error('Invalid timezone'); }
  const clinic = { name: requiredText(input.clinic.name, 160, 'clinic name'), code: configurationCode(input.clinic.code), timezone };
  if (!Array.isArray(input.branches) || input.branches.length < 1 || input.branches.length > 50) throw new Error('Verified branch configuration is required');
  const codes = new Set();
  const branches = input.branches.map(branch => {
    knownFields(branch, ['name', 'code']);
    const code = configurationCode(branch.code);
    if (codes.has(code)) throw new Error('Duplicate branch code');
    codes.add(code);
    return { name: requiredText(branch.name, 160, 'branch name'), code };
  });
  return { approvalReference, clinic, branches };
}
function assertCleanCounts(counts, mode = 'launch') {
  const allowed = mode === 'initialize' ? INITIAL_REFERENCE_TABLES : LAUNCH_REFERENCE_TABLES;
  const nonempty = Object.entries(counts).filter(([table, count]) => !allowed.has(table) && Number(count) !== 0).map(([table]) => table);
  if (nonempty.length) throw new Error(`Clean release rejected nonempty tables: ${nonempty.join(', ')}`);
}
async function listTables(db) {
  const rows = await db('information_schema.tables').select('table_name').where({ table_schema: 'public', table_type: 'BASE TABLE' }).orderBy('table_name');
  const tables = rows.map(row => row.table_name);
  if (REQUIRED_TABLES.some(table => !tables.includes(table))) throw new Error('Required migrated schema is incomplete');
  return tables;
}
async function tableCounts(db, tables) {
  const counts = {};
  for (const table of tables) {
    const row = await db.withSchema('public').from(table).count({ count: '*' }).first();
    counts[table] = Number(row.count);
  }
  return counts;
}
async function assertMigrationManifest(db) {
  const expected = fs.readdirSync(path.join(__dirname, '../database/migrations')).filter(name => name.endsWith('.js')).sort();
  const actual = (await db('knex_migrations').select('name').orderBy('name')).map(row => row.name);
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error('Migration manifest does not match checked-out source');
  return actual.length;
}
async function inspectSnapshot(db) {
  const tables = await listTables(db);
  const migrationCount = await assertMigrationManifest(db);
  const counts = await tableCounts(db, tables);
  assertCleanCounts(counts);
  return { migrationCount, counts, zeroBusinessData: true, staffAccountCount: counts.users };
}
async function inspectCleanRelease(db) {
  if (db.isTransaction) return inspectSnapshot(db);
  return db.transaction(async trx => inspectSnapshot(trx), { isolationLevel: 'repeatable read', readOnly: true });
}
async function initializeCleanRelease(db, input, environment = process.env, verifyTarget = assertConnectedTestDatabase) {
  await verifyTarget(db, environment);
  const configuration = validateConfiguration(input);
  return db.transaction(async trx => {
    const tables = await listTables(trx);
    await trx.raw(`LOCK TABLE ${tables.map(() => '??').join(', ')} IN SHARE ROW EXCLUSIVE MODE`, tables.map(table => `public.${table}`));
    await assertMigrationManifest(trx);
    assertCleanCounts(await tableCounts(trx, tables), 'initialize');
    const clinicId = randomUUID();
    await trx('clinics').insert({ id: clinicId, ...configuration.clinic });
    await trx('branches').insert(configuration.branches.map(branch => ({ id: randomUUID(), clinic_id: clinicId, ...branch })));
    for (const code of authorizationCatalog.permissions) {
      await trx('permissions').insert({ id: randomUUID(), code, description: code, is_active: true }).onConflict('code').ignore();
    }
    const permissions = await trx('permissions').select('id', 'code', 'is_active');
    const permissionByCode = new Map(permissions.map(permission => [permission.code, permission]));
    for (const definition of authorizationCatalog.roles) {
      const roleId = randomUUID();
      await trx('roles').insert({ id: roleId, clinic_id: clinicId, ...definition, is_active: true });
      const permissionCodes = definition.code === 'OWNER'
        ? permissions.filter(permission => permission.is_active && !authorizationCatalog.ownerPermissionExclusions.includes(permission.code)).map(permission => permission.code)
        : authorizationCatalog.grants[definition.code];
      const grants = permissionCodes.map(code => {
        const permission = permissionByCode.get(code);
        if (!permission?.is_active) throw new Error('Canonical permission catalog is inconsistent');
        return { clinic_id: clinicId, role_id: roleId, permission_id: permission.id };
      });
      await trx('role_permissions').insert(grants);
    }
    await trx('audit_logs').insert({ id: randomUUID(), clinic_id: clinicId, actor_user_id: null,
      action: 'CLEAN_RELEASE_INITIALIZED', entity_type: 'clinic', entity_id: clinicId,
      metadata: { approval_reference: configuration.approvalReference, staff_accounts_created: 0, business_records_imported: 0 } });
    return inspectSnapshot(trx);
  });
}
async function main() {
  assertReleaseDatabase();
  const [mode, configPath] = process.argv.slice(2);
  if (!['--verify', '--initialize'].includes(mode) || (mode === '--initialize' && !configPath) || (mode === '--verify' && configPath)) {
    throw new Error('Use --verify or --initialize /absolute/path/to/verified-config.json');
  }
  const knex = require('knex');
  // Do not load dotenv: a forgotten variable must never fall back to a persistent environment.
  for (const key of ['DB_HOST', 'DB_PORT', 'DB_USER']) if (!process.env[key]) throw new Error(`Explicit ${key} is required`);
  const db = knex({ client: 'pg', connection: { host: process.env.DB_HOST, port: Number(process.env.DB_PORT), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME }, pool: { min: 0, max: 1 } });
  try {
    const result = mode === '--verify' ? await inspectCleanRelease(db) : await initializeCleanRelease(db, JSON.parse(fs.readFileSync(configPath, 'utf8')));
    console.log(JSON.stringify(result, null, 2));
  } finally { await db.destroy(); }
}
if (require.main === module) main().catch(() => {
  // Driver errors can include SQL bindings/PII; never forward their messages or stacks.
  console.error('Clean release check failed; no credentials or database values are included. Check verified configuration, isolated target, migration manifest and empty-table prerequisites.');
  process.exitCode = 1;
});
module.exports = { validateConfiguration, assertCleanCounts, assertReleaseDatabase, assertConnectedTestDatabase, initializeCleanRelease, inspectCleanRelease };
