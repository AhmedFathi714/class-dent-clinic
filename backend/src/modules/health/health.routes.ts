import { Router } from "express";
import { db } from "../../shared/database/knex";

const healthRouter = Router();

healthRouter.get("/", (req, res) => {
  res.status(200).json({
    status: "ok",
  });
});

healthRouter.get("/ready", async (_req, res) => {
  try {
    await db.raw("select 1");
    res.status(200).json({ status: "ready" });
  } catch {
    res.status(503).json({ status: "not_ready" });
  }
});

export default healthRouter;
