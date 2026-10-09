import express from "express";
import healthRouter from "./modules/health/health.routes";
import { notFoundMiddleware } from "./shared/middleware/not-found.middleware";
import { errorMiddleware } from "./shared/middleware/error.middleware";

const app = express();

app.use(express.json());

app.use("/api/health", healthRouter);

app.use(notFoundMiddleware);

app.use(errorMiddleware);
export default app;
