import { Router } from "express";
import { db } from "../../shared/database/knex";
import { requireInternalMetricsToken } from "../../shared/middleware/internal-metrics.middleware";
import { applicationMetrics } from "../../shared/observability/metrics";

const metricsRouter = Router();

metricsRouter.get("/metrics", requireInternalMetricsToken(), (_req, res) => {
  res.type("text/plain; version=0.0.4").status(200).send(applicationMetrics.render(db));
});

export default metricsRouter;
