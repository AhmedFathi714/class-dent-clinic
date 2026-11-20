const fs = require('node:fs');
const path = require('node:path');
const { assertProductionDatabaseTarget } = require('./production-database-guard');
const { initializeCleanRelease, inspectCleanRelease } = require('./initialize-clean-release');
const { bootstrapFirstOwner } = require('./bootstrap-first-owner');
const { createRecoveryChallenge, recoverFirstOwner } = require('./recover-first-owner');

const ACTIONS = {
  migrate: 'MIGRATE',
  initialize: 'INITIALIZE',
  verify: 'VERIFY',
  'bootstrap-owner': 'BOOTSTRAP_OWNER',
  'recovery-challenge': 'RECOVERY_CHALLENGE',
  'recover-owner': 'RECOVER_OWNER',
};

function explicitDatabaseConnection(environment) {
  for (const key of ['DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER']) {
    if (!environment[key]) throw new Error(`Explicit ${key} is required`);
  }
  return { host: environment.DB_HOST, port: Number(environment.DB_PORT), user: environment.DB_USER,
    password: environment.DB_PASSWORD, database: environment.DB_NAME };
}

function assertPristineProductionSchema(tables) {
  if (!Array.isArray(tables) || tables.length !== 0) throw new Error('Production migration requires a brand-new empty public schema');
}

async function migratePristineProductionDatabase(db, environment = process.env) {
  await assertProductionDatabaseTarget(db, environment, 'MIGRATE');
  const tables = await db('information_schema.tables').pluck('table_name').where({ table_schema: 'public', table_type: 'BASE TABLE' });
  assertPristineProductionSchema(tables);
  const [batch, migrations] = await db.migrate.latest({ directory: path.join(__dirname, '../database/migrations'), loadExtensions: ['.js'] });
  return { migrationBatch: batch, migrationsApplied: migrations.length };
}

function verifiedJson(file) {
  if (!path.isAbsolute(file)) throw new Error('Operator input paths must be absolute');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

async function runOperator(mode, args, environment = process.env) {
  const expectedAction = ACTIONS[mode];
  if (!expectedAction) throw new Error('Unsupported production operator action');
  const db = require('knex')({ client: 'pg', connection: explicitDatabaseConnection(environment), pool: { min: 0, max: 1 } });
  const verify = (connection, selectedEnvironment) => assertProductionDatabaseTarget(connection, selectedEnvironment, expectedAction);
  try {
    if (mode === 'migrate') {
      if (args.length) throw new Error('Migrate accepts no arguments');
      return await migratePristineProductionDatabase(db, environment);
    }
    if (mode === 'verify') {
      if (args.length) throw new Error('Verify accepts no arguments');
      await verify(db, environment);
      return await inspectCleanRelease(db);
    }
    if (mode === 'initialize') {
      if (args.length !== 1) throw new Error('Initialize requires one verified configuration path');
      return await initializeCleanRelease(db, verifiedJson(args[0]), environment, verify);
    }
    if (mode === 'bootstrap-owner') {
      if (args.length !== 3 || !args.every(path.isAbsolute)) throw new Error('Bootstrap requires absolute manifest, public-key and encrypted-output paths');
      return await bootstrapFirstOwner(db, verifiedJson(args[0]), fs.readFileSync(args[1], 'utf8'), args[2], environment, verify);
    }
    if (mode === 'recovery-challenge') {
      if (args.length !== 3 || !path.isAbsolute(args[1]) || !path.isAbsolute(args[2])) throw new Error('Recovery challenge requires account id, public-key and output paths');
      return await createRecoveryChallenge(db, args[0], fs.readFileSync(args[1], 'utf8'), args[2], environment, verify);
    }
    if (args.length !== 4 || !args.slice(0, 3).every(path.isAbsolute)) throw new Error('Recovery requires absolute request, public-key, output paths and approval reference');
    return await recoverFirstOwner(db, verifiedJson(args[0]), fs.readFileSync(args[1], 'utf8'), args[2], args[3], environment, verify);
  } finally {
    await db.destroy();
  }
}

if (require.main === module) {
  const [mode, ...args] = process.argv.slice(2);
  runOperator(mode, args).then((result) => console.log(JSON.stringify(result))).catch(() => {
    console.error('Production operator refused or failed. No credentials, database identifiers or driver diagnostics are printed. Verify the local target, one-shot action, protected inputs and empty-state prerequisites.');
    process.exitCode = 1;
  });
}

module.exports = { ACTIONS, explicitDatabaseConnection, assertPristineProductionSchema, migratePristineProductionDatabase, runOperator };
