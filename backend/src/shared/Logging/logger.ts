import pino from "pino";
import { env } from "../../config/env";

const getLogLevel = (): string => {
  if (env.NODE_ENV === "production") {
    return "info";
  }

  if (env.NODE_ENV === "test") {
    return "warn";
  }

  return "debug";
};

const isDevelopment = env.NODE_ENV === "development";

export const logger = pino({
  level: getLogLevel(),

  timestamp: pino.stdTimeFunctions.isoTime,

  redact: {
    paths: [
      "password",
      "*.password",

      "token",
      "*.token",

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
