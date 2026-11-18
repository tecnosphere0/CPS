/**
 * backend/lib/sendServerError.ts
 *
 * Central HTTP 500 Internal Server Error handler (AUTH 09 / Review #12).
 * Strictly prevents leaking Prisma errors, database internals, SQL syntax,
 * environment variables, or stack traces in HTTP responses.
 *
 * Server-side: Logs full error details with correlationId and structured logger.
 * Client-side: Returns generic error message with correlationId for traceability.
 */

import { Request, Response } from "express";
import { logger } from "./logger.js";
import { sanitizeCorrelationId } from "../middleware/auditContext.js";

export function sendServerError(
  req: Request | null | undefined,
  res: Response,
  err: any,
  context?: string
): Response {
  const rawCorr = req?.headers?.["x-correlation-id"];
  const correlationId = sanitizeCorrelationId(rawCorr);

  // Set correlation header on response if not already set
  try {
    if (!res.headersSent) {
      res.setHeader("x-correlation-id", correlationId);
    }
  } catch {}

  const ctxName = context || "InternalServerError";
  logger.error(
    {
      err: {
        message: err?.message,
        name: err?.name,
        code: err?.code,
        stack: err?.stack,
      },
      correlationId,
      path: req?.originalUrl || req?.url,
      method: req?.method,
    },
    `[${ctxName}] 500 Internal Server Error`
  );

  return res.status(500).json({
    success: false,
    status: "error",
    code: "INTERNAL_SERVER_ERROR",
    message: "An internal server error occurred. Please contact support.",
    correlationId,
  });
}

export default sendServerError;
