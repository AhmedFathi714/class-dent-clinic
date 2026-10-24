import app from "./app";

import { logger } from "./shared/Logging/logger";
import { assertProductionSafety } from "./shared/config/production-safety";
import { resolveRuntimeEnvironment } from "./shared/config/runtime-environment";
import { db } from "./shared/database/knex";
import { assertSchemaCompatibility } from "./shared/database/schema-compatibility";

const port = Number(process.env.PORT ?? 3003);

async function start() {
  const runtimeEnvironment = resolveRuntimeEnvironment();
  assertProductionSafety();
  const schema = await assertSchemaCompatibility(db);
  app.listen(port, () => {
    logger.info({ runtimeEnvironment, migrationCount: schema.appliedCount, latestMigration: schema.latestMigration, port }, "Server is ready");
  });
}

void start().catch(async (error) => {
  logger.fatal({ err: error }, "Backend startup rejected");
  await db.destroy().catch(() => undefined);
  process.exitCode = 1;
});
