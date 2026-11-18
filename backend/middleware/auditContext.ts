/**
 * backend/middleware/auditContext.ts
 *
 * AsyncLocalStorage context propagation for audit logging (AUTH 09).
 * Propagates authenticated user ID, IP address, user agent, and correlation ID
 * across asynchronous execution chains without requiring manual controller parameter threading.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { Request, Response, NextFunction } from "express";
import { v4 as uuidv4 } from "uuid";
import { getClientIp } from "../lib/getClientIp.js";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Validates and sanitizes a correlation ID from headers.
 * Accepts only a single string matching the UUID regex; otherwise generates a new uuidv4.
 * Never echoes unvalidated or malformed input into response headers (AUTH 09 / Review #6).
 */
export function sanitizeCorrelationId(headerValue: unknown): string {
  if (typeof headerValue === "string") {
    const trimmed = headerValue.trim();
    if (UUID_REGEX.test(trimmed)) {
      return trimmed.toLowerCase();
    }
  }
  return uuidv4();
}

export interface AuditContext {
  userId?: string | null;
  userRole?: string | null;
  userName?: string | null;
  ip: string;
  correlationId: string;
  userAgent?: string;
  actionLogged?: boolean;
}

export const auditStorage = new AsyncLocalStorage<AuditContext>();

/**
 * Retrieve the current request's audit context from AsyncLocalStorage.
 */
export function getAuditContext(): AuditContext | undefined {
  return auditStorage.getStore();
}

/**
 * Mark that a specific domain audit action has already been logged for this request.
 */
export function markAuditActionLogged(): void {
  const store = auditStorage.getStore();
  if (store) {
    store.actionLogged = true;
  }
}

/**
 * Set or update authenticated user information in the active audit context.
 */
export function setAuthenticatedAuditContext(user?: {
  id?: string;
  _id?: string;
  role?: string;
  name?: string;
  fullName?: string;
} | null): void {
  const store = auditStorage.getStore();
  if (store && user) {
    store.userId = user.id || user._id || null;
    store.userRole = user.role || null;
    store.userName = user.fullName || user.name || null;
  }
}

/**
 * Express middleware to initialize AsyncLocalStorage context for every incoming request.
 */
export function auditContextMiddleware(req: Request, res: Response, next: NextFunction): void {
  const correlationId = sanitizeCorrelationId(req.headers["x-correlation-id"]);
  res.setHeader("x-correlation-id", correlationId);

  // Extract client IP safely respecting trust proxy configuration (AUTH 09)
  const ip = getClientIp(req);

  const initialContext: AuditContext = {
    userId: null,
    userRole: null,
    userName: null,
    ip,
    correlationId,
    userAgent: (req.headers["user-agent"] as string) || "",
    actionLogged: false,
  };

  auditStorage.run(initialContext, () => {
    next();
  });
}
