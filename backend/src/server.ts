import app from "./app";
import { env } from "./config/env";
import { logger } from "./shared/Logging/logger";

const PORT = env.PORT;

app.listen(PORT, () => {
  logger.info(`Server is running on port ${PORT}`);
});
