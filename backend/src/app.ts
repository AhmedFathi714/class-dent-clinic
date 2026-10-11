import express from "express";
import authRouter from "./modules/auth/auth.routes";
import healthRouter from "./modules/health/health.routes";
import { notFoundMiddleware } from "./shared/middleware/not-found.middleware";
import { errorMiddleware } from "./shared/middleware/error.middleware";

const app = express();

if (process.env.TRUST_PROXY === "true") app.set("trust proxy", 1);

app.use(express.json());

app.use("/api/health", healthRouter);
app.use("/api/auth", authRouter);

app.use(notFoundMiddleware);

app.use(errorMiddleware);
export default app;
