/**
 * lib/logger.ts
 *
 * Structured, high-performance logger powered by Pino with automatic sensitive field redaction.
 * Ensures passwords, JWTs, and authorization credentials are never logged in plain text.
 */

import pino from "pino";
import { pinoHttp } from "pino-http";
import authConfig from "../config/authConfig.js";

export const logger = pino({
  level: process.env.LOG_LEVEL || "info",
  redact: {
    paths: authConfig.redactKeys,
    censor: "[REDACTED]",
  },
  timestamp: pino.stdTimeFunctions.isoTime,
});

export const httpLogger = pinoHttp({
  logger,
  autoLogging: {
    ignore: (req) => req.url === "/health" || req.url === "/api/health",
  },
  serializers: {
    req(req) {
      return {
        id: req.id,
        method: req.method,
        url: (req.url || "").split("?")[0].split("#")[0],
        remoteAddress: req.remoteAddress,
      };
    },
    res(res) {
      return {
        statusCode: res.statusCode,
      };
    },
  },
});

export default logger;
