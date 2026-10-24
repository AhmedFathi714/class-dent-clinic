export function assertProductionSafety(environment: NodeJS.ProcessEnv = process.env) {
  if (environment.NODE_ENV !== "production") return;
  const unsafe = ["ALLOW_TEST_DB_RESET", "RUN_DB_INTEGRATION", "ALLOW_DISPOSABLE_DB_VERIFICATION", "ALLOW_UNSCANNED_DOCUMENT_UPLOADS"].filter((name) => environment[name] === "true");
  if (unsafe.length) throw new Error(`Production startup rejected unsafe test flags: ${unsafe.join(", ")}`);
  if (environment.PAYMENT_GATEWAY_ENABLED === "true") throw new Error("Production payment gateway activation is unavailable until an approved provider adapter is implemented");
  if (!environment.PRIVATE_STORAGE_ROOT) throw new Error("Production PRIVATE_STORAGE_ROOT must be an explicit persistent private path");
}
