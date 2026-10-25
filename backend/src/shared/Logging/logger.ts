import "dotenv/config";
import pino from "pino";
import { applicationVersion } from "../observability/release";
import { currentRequestContext } from "../observability/request-context";

const nodeEnv = process.env.NODE_ENV ?? "development";

const getLogLevel = (): string => {
  if (nodeEnv === "production") {
    return "info";
  }

  if (nodeEnv === "test") {
    return "warn";
  }

  return "debug";
};

const isDevelopment = nodeEnv === "development";

export const logger = pino({
  level: getLogLevel(),

  timestamp: pino.stdTimeFunctions.isoTime,

  base: {
    service: "class-dent-api",
    environment: process.env.CLASS_DENT_ENVIRONMENT ?? nodeEnv,
    release: applicationVersion,
  },

  mixin() {
    const context = currentRequestContext();
    return context ? { requestId: context.requestId } : {};
  },

  redact: {
    paths: [
      "password",
      "*.password",

      "token",
      "*.token",
      "accessToken",
      "*.accessToken",
      "refreshToken",
      "*.refreshToken",
      "resetToken",
      "*.resetToken",
      "invitationToken",
      "*.invitationToken",
      "tokenHash",
      "*.tokenHash",
      "passwordHash",
      "*.passwordHash",
      "req.body.password",
      "req.body.currentPassword",
      "req.body.newPassword",
      "req.body.token",

      "authorization",
      "*.authorization",

      "cookie",
      "*.cookie",

      "session",
      "*.session",

      "sessionId",
      "*.sessionId",

      "req.headers.authorization",
      "req.headers.cookie",
      "*.headers",
      "req.body",
      "res.body",
    ],
    censor: "[REDACTED]",
  },

  transport: isDevelopment
    ? {
        target: "pino-pretty",
        options: {
          colorize: true,
          translateTime: "SYS:standard",
          ignore: "pid,hostname",
        },
      }
    : undefined,
});
