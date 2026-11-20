const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const UNSAFE_FLAGS = ['ALLOW_TEST_DB_RESET', 'RUN_DB_INTEGRATION', 'ALLOW_DISPOSABLE_DB_VERIFICATION', 'TEST_NOW_ISO'];

function localDatabaseHost(host) {
  return LOCAL_HOSTS.has(host.toLowerCase()) || host.startsWith('/');
}

function protectedDatabaseName(name) {
  return /(^|[_-])(test|uat|staging|dev|development)([_-]|$)|product[_-]stabilization|human[_-]uat/i.test(name);
}

function assertProductionOperatorEnvironment(environment, expectedAction) {
  const reasons = [];
  const database = String(environment.DB_NAME || '');
  const approvedDatabase = String(environment.CLASS_DENT_PRODUCTION_DATABASE || '');
  const databaseUser = String(environment.DB_USER || '');
  const approvedUser = String(environment.CLASS_DENT_PRODUCTION_DATABASE_USER || '');
  const host = String(environment.DB_HOST || '');
  const port = Number(environment.DB_PORT);

  if (environment.NODE_ENV !== 'production') reasons.push('NODE_ENV must be production');
  if (environment.CLASS_DENT_ENVIRONMENT !== 'production') reasons.push('CLASS_DENT_ENVIRONMENT must be production');
  if (environment.CLASS_DENT_OPERATOR_ACTION !== expectedAction) reasons.push('operator action does not match the command');
  if (!database || database !== approvedDatabase) reasons.push('database must exactly match CLASS_DENT_PRODUCTION_DATABASE');
  if (!databaseUser || databaseUser !== approvedUser) reasons.push('database user must exactly match CLASS_DENT_PRODUCTION_DATABASE_USER');
  if (!host || !localDatabaseHost(host)) reasons.push('database host must be local or a Unix socket');
  if (!Number.isInteger(port) || port < 1 || port > 65535) reasons.push('DB_PORT must be explicit and valid');
  if (protectedDatabaseName(database)) reasons.push('protected UAT, test or development database names are forbidden');
  if (UNSAFE_FLAGS.some((name) => environment[name])) reasons.push('test or time-override flags are forbidden');
  if (reasons.length) throw new Error(`Production operator refused: ${reasons.join('; ')}`);
  return database;
}

async function assertProductionDatabaseTarget(db, environment, expectedAction) {
  const database = assertProductionOperatorEnvironment(environment, expectedAction);
  const result = await db.raw(`SELECT current_database() AS name, current_user AS user_name,
    host(inet_server_addr()) AS server_address, inet_server_port() AS server_port`);
  const row = result.rows?.[0];
  const configuredHost = String(environment.DB_HOST);
  const connectedLocally = configuredHost.startsWith('/')
    ? row?.server_address === null
    : LOCAL_HOSTS.has(String(row?.server_address || '').toLowerCase());
  const portMatches = configuredHost.startsWith('/') || Number(row?.server_port) === Number(environment.DB_PORT);
  if (!row || row.name !== database || row.user_name !== environment.CLASS_DENT_PRODUCTION_DATABASE_USER || !connectedLocally || !portMatches) {
    throw new Error('Connected database identity is not the approved local production target');
  }
  return database;
}

module.exports = { assertProductionOperatorEnvironment, assertProductionDatabaseTarget };
