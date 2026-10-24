function assertSafeTestDatabase(environment = process.env) {
  const databaseName = String(environment.DB_NAME || "");
  const expectedDatabaseName = String(environment.TEST_DATABASE_NAME || "");
  const reasons = [];

  if (environment.NODE_ENV !== "test") reasons.push("NODE_ENV must be test");
  if (environment.ALLOW_TEST_DB_RESET !== "true") reasons.push("ALLOW_TEST_DB_RESET must be true");
  if (environment.RUN_DB_INTEGRATION !== "true") reasons.push("RUN_DB_INTEGRATION must be true");
  if (!databaseName.endsWith("_test")) reasons.push("DB_NAME must end with _test");
  if (/(^|_)(prod|production|dev|development)(_|$)/i.test(databaseName)) reasons.push("DB_NAME must not be production-like or development-like");
  if (!expectedDatabaseName || databaseName !== expectedDatabaseName) reasons.push("DB_NAME must exactly match TEST_DATABASE_NAME");

  if (reasons.length > 0) {
    throw new Error(`Refusing destructive database test setup: ${reasons.join("; ")}`);
  }
  return databaseName;
}

module.exports = { assertSafeTestDatabase };
