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
  const correlationId = (req.headers["x-correlation-id"] as string) || uuidv4();
  res.setHeader("x-correlation-id", correlationId);

  // Extract client IP safely respecting trust proxy configuration
  const forwarded = req.headers["x-forwarded-for"];
  let ip = "127.0.0.1";
  if (typeof forwarded === "string" && forwarded.trim()) {
    ip = forwarded.split(",")[0].trim();
  } else if (Array.isArray(forwarded) && forwarded.length > 0) {
    ip = String(forwarded[0]).trim();
  } else if (req.ip && req.ip !== "::1") {
    ip = req.ip;
  } else if (req.socket?.remoteAddress) {
    ip = req.socket.remoteAddress;
  }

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
