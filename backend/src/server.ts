import app from "./app";

import { logger } from "./shared/Logging/logger";

const port = Number(process.env.PORT ?? 3003);

app.listen(port, () => {
  logger.info(`Server is running on port ${port}`);
});
