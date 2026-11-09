/**
 * middleware/auditLogger.ts
 *
 * Logs user actions and audit trails to PostgreSQL:
 *  - Module 01 native table: `audit_logs` via Prisma
 *  - Legacy table: `app_records` (model = 'audit_log') for backward compatibility
 *
 * Integrated with AsyncLocalStorage (auditContext.ts) for transparent context propagation
 * across asynchronous service boundaries without parameter threading (AUTH 09).
 */

import { Request, Response, NextFunction } from "express";
import { query } from "../config/db.js";
import { prisma, sanitizeAuditPayload } from "../lib/prisma.js";
import { logger } from "../lib/logger.js";
import { v4 as uuidv4 } from "uuid";
import { getAuditContext, markAuditActionLogged, sanitizeCorrelationId } from "./auditContext.js";
import { hashEmail } from "../lib/crypto.js";
import authConfig from "../config/authConfig.js";
import { getClientIp } from "../lib/getClientIp.js";

const AUDIT_MODEL = "audit_log";

export interface CustomRequest extends Request {
  user?: {
    _id?: string;
    id?: string;
    name?: string;
    fullName?: string;
    role?: string;
    [key: string]: any;
  };
}

export const getRequestIp = (req?: CustomRequest | null): string => {
  if (!req) {
    const ctx = getAuditContext();
    return ctx?.ip || "127.0.0.1";
  }
  return getClientIp(req);
};

/**
 * Extracts a clean path without query strings (?...) or hashes (#...)
 * Guarantees query strings containing PII, tokens, or search parameters are NEVER recorded in audit logs (AUTH 09).
 */
export function getCleanPath(req?: CustomRequest | Request | null): string {
  if (!req) return "";
  const raw =
    (typeof req.originalUrl === "string" && req.originalUrl) ||
    (typeof req.url === "string" && req.url) ||
    (typeof req.path === "string" && (req.baseUrl ? `${req.baseUrl}${req.path}` : req.path)) ||
    "";
  return raw.split("?")[0].split("#")[0].trim() || "/";
}

export interface AuditLogOptions {
  resourceId?: string | number | null;
  detail?: string;
  status?: string;
  before?: any;
  after?: any;
  ip?: string;
  correlationId?: string;
  clinician_id?: string | number | null;
}

/**
 * logAudit — call anywhere to record a state-changing or security audit action.
 * Accepts either an Express Request as first parameter or can pull context from AsyncLocalStorage.
 */
let auditFailureCounter = 0;
export function getAuditFailureCount(): number {
  return auditFailureCounter;
}
export function resetAuditFailureCount(): void {
  auditFailureCounter = 0;
}

export const logAudit = async (
  req: CustomRequest | null | undefined,
  action: string,
  resource: string,
  opts: AuditLogOptions = {}
): Promise<void> => {
  try {
    markAuditActionLogged();
  if (req) {
    (req as any)._auditActionLogged = true;
  }
    if (req) {
      (req as any)._auditActionLogged = true;
    }
    const ctx = getAuditContext();

    const userIdVal = req?.user?._id || req?.user?.id || ctx?.userId || null;
    const isUuid = userIdVal && /^[0-9a-f-]{36}$/i.test(String(userIdVal));
    const ip = opts.ip ?? (req ? getRequestIp(req) : ctx?.ip ?? "127.0.0.1");
    const rawCorr = req?.headers?.["x-correlation-id"];
    const correlationId = opts.correlationId || ctx?.correlationId || (rawCorr ? sanitizeCorrelationId(rawCorr) : uuidv4());
    const userAgent = (req?.headers?.["user-agent"] as string) || ctx?.userAgent || "";
    const userName = req?.user?.name || req?.user?.fullName || ctx?.userName || "System";
    const userRole = req?.user?.role || ctx?.userRole || "system";

    const sanitizedDetail = opts.detail
      ? String(opts.detail)
          .replace(/(\/[^\s\?#]+)\?[^\s]*/g, "$1")
          .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, "[REDACTED_EMAIL]")
      : "";

    const enrichedAfter = {
      ...(opts.after ? sanitizeAuditPayload(opts.after) : {}),
      correlationId,
      status: opts.status ?? "success",
      detail: sanitizedDetail || undefined,
      clinician_id: opts.clinician_id ? String(opts.clinician_id) : undefined,
    };

    // 1. Write to Module 01 Prisma audit_logs table (sanitized)
    try {
      await prisma.auditLog.create({
        data: {
          id: uuidv4(),
          user: isUuid ? { connect: { id: String(userIdVal) } } : undefined,
          action,
          entity: resource,
          entityId: opts.resourceId != null ? String(opts.resourceId) : null,
          ipAddress: ip,
          before: opts.before ? sanitizeAuditPayload(opts.before) : undefined,
          after: enrichedAfter,
          createdAt: new Date(),
        },
      });
    } catch (prismaErr: any) {
      auditFailureCounter++;
      logger.error(
        {
          action,
          resource,
          err: { message: prismaErr?.message, code: prismaErr?.code },
        },
        "[logAudit ERROR] Prisma audit write failed"
      );
    }

    // 2. Write to app_records for backward compatibility (sanitized)
    const legacyData = {
      action,
      resource,
      resourceId: opts.resourceId != null ? String(opts.resourceId) : null,
      detail: sanitizedDetail,
      status: opts.status ?? "success",

      // Who
      userId: userIdVal,
      user: userIdVal,
      userName,
      userRole,

      // Diff
      before: opts.before ? sanitizeAuditPayload(opts.before) : null,
      after: enrichedAfter,

      // Context
      ip,
      correlationId,
      userAgent,
      createdAt: new Date().toISOString(),
    };

    try {
      await query(
        `INSERT INTO app_records (model, id, data, created_at, updated_at)
         VALUES ($1, $2, $3::jsonb, NOW(), NOW())`,
        [AUDIT_MODEL, uuidv4(), JSON.stringify(legacyData)]
      );
    } catch (legacyErr: any) {
      auditFailureCounter++;
      logger.error(
        {
          action,
          resource,
          err: { message: legacyErr?.message, code: legacyErr?.code },
        },
        "[logAudit ERROR] Legacy app_records write failed"
      );
    }
  } catch (err: any) {
    // Never throw — general request audit stays best-effort but visible (AUTH 09)
    auditFailureCounter++;
    logger.error(
      {
        action,
        resource,
        err: { message: err?.message, code: err?.code },
      },
      "[logAudit ERROR] Audit logging failed"
    );
  }
};

/**
 * Transactional Audit Logger (AUTH 09)
 * Used for security-critical actions (permission and role changes, deactivation and reactivation,
 * password reset, GDPR actions, user creation).
 * Writes inside the database transaction tx. If the audit write fails, the entire transaction rolls back.
 */
export async function logAuditTx(
  tx: any,
  req: CustomRequest | null | undefined,
  action: string,
  resource: string,
  opts: AuditLogOptions = {}
): Promise<void> {
  markAuditActionLogged();
  if (req) {
    (req as any)._auditActionLogged = true;
  }
  const ctx = getAuditContext();

  const userIdVal = req?.user?._id || req?.user?.id || ctx?.userId || null;
  const isUuid = userIdVal && /^[0-9a-f-]{36}$/i.test(String(userIdVal));
  const ip = opts.ip ?? (req ? getRequestIp(req) : ctx?.ip ?? "127.0.0.1");
  const rawCorr = req?.headers?.["x-correlation-id"];
  const correlationId = opts.correlationId || ctx?.correlationId || (rawCorr ? sanitizeCorrelationId(rawCorr) : uuidv4());
  const userAgent = (req?.headers?.["user-agent"] as string) || ctx?.userAgent || "";
  const userName = req?.user?.name || req?.user?.fullName || ctx?.userName || "System";
  const userRole = req?.user?.role || ctx?.userRole || "system";

  const sanitizedDetail = opts.detail
    ? String(opts.detail)
        .replace(/(\/[^\s\?#]+)\?[^\s]*/g, "$1")
        .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, "[REDACTED_EMAIL]")
    : "";

  const enrichedAfter = {
    ...(opts.after ? sanitizeAuditPayload(opts.after) : {}),
    correlationId,
    status: opts.status ?? "success",
    detail: sanitizedDetail || undefined,
    clinician_id: opts.clinician_id ? String(opts.clinician_id) : undefined,
  };

  // Transactional write to Module 01 Prisma audit_logs table (failure rolls back tx)
  await tx.auditLog.create({
    data: {
      id: uuidv4(),
      user: isUuid ? { connect: { id: String(userIdVal) } } : undefined,
      action,
      entity: resource,
      entityId: opts.resourceId != null ? String(opts.resourceId) : null,
      ipAddress: ip,
      before: opts.before ? sanitizeAuditPayload(opts.before) : undefined,
      after: enrichedAfter,
      createdAt: new Date(),
    },
  });

  // Best-effort write to app_records for legacy compatibility
  try {
    const legacyData = {
      action,
      resource,
      resourceId: opts.resourceId != null ? String(opts.resourceId) : null,
      detail: sanitizedDetail,
      status: opts.status ?? "success",
      userId: userIdVal,
      user: userIdVal,
      userName,
      userRole,
      before: opts.before ? sanitizeAuditPayload(opts.before) : null,
      after: enrichedAfter,
      ip,
      correlationId,
      userAgent,
      createdAt: new Date().toISOString(),
    };
    await query(
      `INSERT INTO app_records (model, id, data, created_at, updated_at)
       VALUES ($1, $2, $3::jsonb, NOW(), NOW())`,
      [AUDIT_MODEL, uuidv4(), JSON.stringify(legacyData)]
    );
  } catch (err: any) {
    logger.warn({ err: { message: err?.message } }, "[logAuditTx app_records WARNING]");
  }
}


/**
 * Communications Audit Logger (AUTH 09):
 * Records recipient email hash/masked, template name, and subject.
 * STRICT SECURITY INVARIANT: NEVER stores email or message body.
 */
export async function logCommunicationAudit({
  recipientEmail,
  subject,
  templateName,
  channel = "EMAIL",
  status = "SENT",
  req,
}: {
  recipientEmail: string;
  subject: string;
  templateName: string;
  channel?: "EMAIL" | "SMS" | "NOTIFICATION";
  status?: string;
  req?: CustomRequest | null;
}): Promise<void> {
  const normalizedEmail = String(recipientEmail || "").toLowerCase().trim();
  const maskedEmail = normalizedEmail.replace(
    /^(.)(.*)(@.*)$/,
    (_, first, middle, domain) => `${first}${"*".repeat(Math.max(1, middle.length))}${domain}`
  );
  const emailHashVal = normalizedEmail ? hashEmail(normalizedEmail) : null;

  await logAudit(req, "SEND_COMMUNICATION", "Communication", {
    detail: `Sent ${channel} [${templateName}]: ${subject}`,
    status,
    before: null,
    after: {
      channel,
      templateName,
      subject,
      recipientMasked: maskedEmail,
      recipientHash: emailHashVal,
      // Invariant: no body content persisted
    },
  });
}

/**
 * Manual Override Audit Logger (AUTH 09):
 * Records who, when, what was overridden, reason, previous value, and new value.
 */
export async function logManualOverride({
  resource,
  resourceId,
  reason,
  before,
  after,
  req,
}: {
  resource: string;
  resourceId?: string | number | null;
  reason: string;
  before: any;
  after: any;
  req?: CustomRequest | null;
}): Promise<void> {
  await logAudit(req, "MANUAL_OVERRIDE", resource, {
    resourceId,
    detail: `Manual override on ${resource}: ${reason}`,
    status: "override",
    before,
    after: {
      ...after,
      overrideReason: reason,
      overriddenAt: new Date().toISOString(),
    },
  });
}

/**
 * Automatic Write-Paths Middleware (AUTH 09):
 * Guarantees that any state-changing write path (POST, PUT, PATCH, DELETE) that succeeds
 * will produce an audit trail entry if the controller did not log a domain-specific one.
 */
export function auditWritePathsMiddleware(req: Request, res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  const isWriteMethod = ["POST", "PUT", "PATCH", "DELETE"].includes(method);

  if (!isWriteMethod) {
    return next();
  }

  // Exempt public auth endpoints that handle their own explicit specialized logging
  const path = getCleanPath(req);
  if (path.startsWith("/api/auth/login") || path.startsWith("/api/auth/logout")) {
    return next();
  }

  // Synchronously capture audit context from ALS in middleware body (AUTH 09 / Review N8)
  const ctx = getAuditContext();

  res.on("finish", () => {
    // Only capture successful or handled write operations
    if (res.statusCode >= 200 && res.statusCode < 400) {
      const alreadyLogged = Boolean(ctx?.actionLogged || (req as any)._auditActionLogged);
      if (!alreadyLogged) {
        const base = (req.baseUrl || "").replace(/^\/api\/?/, "");
        const routePath = (req.route?.path ? `${req.baseUrl || ""}${req.route.path}` : "").replace(/^\/api\/?/, "");
        const fallback = path.replace(/^\/api\/?/, "").split("/")[0];
        const rawResource = base || routePath.split("/")[0] || fallback || "System";
        const resource = rawResource.replace(/[^a-zA-Z0-9_-]/g, "") || "System";
        logAudit(req as CustomRequest, `HTTP_${method}`, resource, {
          detail: `${method} ${path} (${res.statusCode})`,
          status: "success",
          after: {
            method,
            path,
            statusCode: res.statusCode,
          },
        }).catch(() => {});
      }
    }
  });

  next();
}

/**
 * Audit Retention Purge (AUTH 09):
 * TODO: [Open Point 8 - CPS to confirm] The running application must NEVER delete audit_logs rows.
 * Any future long-term purge must be an offline script, disabled by default, requiring both
 * AUDIT_RETENTION_DAYS and an explicit --execute flag. In-application purge is permanently disabled.
 */
