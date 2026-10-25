import { Router } from "express";
import { db } from "../../shared/database/knex";
import { applicationMetrics } from "../../shared/observability/metrics";
import { applicationVersion } from "../../shared/observability/release";

const healthRouter = Router();

healthRouter.get("/", (req, res) => {
  res.status(200).json({
    status: "ok",
    version: applicationVersion,
  });
});

healthRouter.get("/ready", async (_req, res) => {
  try {
    await db.raw("select 1");
    applicationMetrics.databaseReadiness(true);
    res.status(200).json({ status: "ready", version: applicationVersion });
  } catch {
    applicationMetrics.databaseReadiness(false);
    res.locals.eventOutcome = "TECHNICAL_FAILURE";
    res.status(503).json({ status: "not_ready", version: applicationVersion });
  }
});

export default healthRouter;
