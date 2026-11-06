/**
 * middleware/auditLogger.ts
 *
 * Logs user actions and audit trails to PostgreSQL:
 *  - Module 01 native table: `audit_logs` via Prisma
 *  - Legacy table: `app_records` (model = 'audit_log') for backward compatibility
 */

import { Request } from "express";
import { query } from "../config/db.js";
import { prisma, sanitizeAuditPayload } from "../lib/prisma.js";
import { logger } from "../lib/logger.js";
import { v4 as uuidv4 } from "uuid";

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

export const getRequestIp = (req: CustomRequest): string => {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim())
    return forwarded.split(",")[0].trim();
  if (Array.isArray(forwarded) && forwarded.length > 0)
    return String(forwarded[0]).trim();
  if (req.ip && req.ip !== "::1") return req.ip;
  return "unknown";
};

export interface AuditLogOptions {
  resourceId?: string | number | null;
  detail?: string;
  status?: string;
  before?: any;
  after?: any;
  ip?: string;
}

/**
 * logAudit — call anywhere in a controller to record an action.
 *
 * @param {CustomRequest} req
 * @param {string} action    — e.g. "LOGIN", "CREATE_CLIENT", "DELETE_USER"
 * @param {string} resource  — e.g. "User", "PCN", "Practice"
 * @param {AuditLogOptions} opts — { resourceId, detail, before, after, status }
 */
export const logAudit = async (
  req: CustomRequest,
  action: string,
  resource: string,
  opts: AuditLogOptions = {}
): Promise<void> => {
  try {
    const userIdVal = req.user?._id || req.user?.id || null;
    const isUuid = userIdVal && /^[0-9a-f-]{36}$/i.test(String(userIdVal));
    const ip = opts.ip ?? getRequestIp(req);
    const userAgent = (req.headers?.["user-agent"] as string) || "";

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
          after: opts.after ? sanitizeAuditPayload(opts.after) : undefined,
          createdAt: new Date(),
        },
      });
    } catch (prismaErr: any) {
      logger.warn({ err: prismaErr }, "[logAudit Prisma WARNING]");
    }

    // 2. Write to app_records for backward compatibility (sanitized)
    const sanitizedDetail = opts.detail
      ? String(opts.detail).replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, "[REDACTED_EMAIL]")
      : "";

    const legacyData = {
      action,
      resource,
      resourceId: opts.resourceId != null ? String(opts.resourceId) : null,
      detail: sanitizedDetail,
      status: opts.status ?? "success",

      // Who
      userId: userIdVal,
      user: userIdVal,
      userName: req.user?.name || req.user?.fullName || "System",
      userRole: req.user?.role || "system",

      // Diff
      before: opts.before ? sanitizeAuditPayload(opts.before) : null,
      after: opts.after ? sanitizeAuditPayload(opts.after) : null,

      // Context
      ip,
      userAgent,
      createdAt: new Date().toISOString(),
    };

    await query(
      `INSERT INTO app_records (model, id, data, created_at, updated_at)
       VALUES ($1, $2, $3::jsonb, NOW(), NOW())`,
      [AUDIT_MODEL, uuidv4(), JSON.stringify(legacyData)]
    );
  } catch (err: any) {
    // Never throw — audit must not crash the main request
    logger.error({ err }, "[logAudit ERROR]");
  }
};
