/**
 * controllers/auditController.ts
 *
 * AUTH 09: Full Audit Trail query endpoint (Super Admin only).
 * Supports pagination, and filtering by:
 *  - userId / user
 *  - action
 *  - entity / resource
 *  - startDate / dateFrom
 *  - endDate / dateTo
 *  - status
 */

import { Request, Response, NextFunction } from "express";
import { query } from "../config/db.js";
import { sendServerError } from "../lib/sendServerError.js";

const AUDIT_MODEL = "audit_log";

function mapRow(row: any) {
  if (!row) return null;
  const d = row.data || {};
  return {
    _id:           row.id,
    id:            row.id,
    action:        d.action        || "",
    resource:      d.resource      || d.entity   || "",
    entity:        d.entity        || d.resource || "",
    resourceId:    d.resourceId    || d.entityId || null,
    entityId:      d.entityId      || d.resourceId || null,
    detail:        d.detail        || d.after?.detail || "",
    status:        d.status        || d.after?.status || "success",
    userName:      d.userName      || "System",
    userRole:      d.userRole      || "system",
    userId:        d.userId        || d.user || null,
    ip:            d.ip            || d.ipAddress || "",
    ipAddress:     d.ipAddress     || d.ip || "",
    correlationId: d.correlationId || d.after?.correlationId || null,
    userAgent:     d.userAgent     || "",
    before:        d.before        || null,
    after:         d.after         || null,
    createdAt:     d.createdAt     || row.created_at?.toISOString?.() || null,
  };
}

// GET /api/audit
export const getAuditLogs = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const page   = Math.max(1, parseInt(req.query.page as string,  10) || 1);
    const limit  = Math.min(200, parseInt(req.query.limit as string, 10) || 50);
    const offset = (page - 1) * limit;

    const conditions = [`model = $1`];
    const params: any[] = [AUDIT_MODEL];
    let idx = 2;

    const action = req.query.action as string;
    if (action) {
      conditions.push(`data->>'action' = $${idx++}`);
      params.push(action);
    }

    const entity = (req.query.entity as string) || (req.query.resource as string);
    if (entity) {
      conditions.push(`(data->>'resource' = $${idx} OR data->>'entity' = $${idx})`);
      params.push(entity);
      idx++;
    }

    const status = req.query.status as string;
    if (status) {
      conditions.push(`data->>'status' = $${idx++}`);
      params.push(status);
    }

    const user = (req.query.userId as string) || (req.query.user as string);
    if (user) {
      conditions.push(`(data->>'userId' = $${idx} OR data->>'user' = $${idx})`);
      params.push(user);
      idx++;
    }

    const dateFrom = (req.query.startDate as string) || (req.query.dateFrom as string);
    if (dateFrom) {
      conditions.push(`created_at >= $${idx++}`);
      params.push(new Date(dateFrom));
    }

    const dateTo = (req.query.endDate as string) || (req.query.dateTo as string);
    if (dateTo) {
      conditions.push(`created_at <= $${idx++}`);
      params.push(new Date(dateTo));
    }

    const where     = conditions.join(" AND ");
    const limitIdx  = idx++;
    const offsetIdx = idx++;

    const [logsResult, countResult] = await Promise.all([
      query(
        `SELECT id, data, created_at FROM app_records
         WHERE ${where}
         ORDER BY created_at DESC
         LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
        [...params, limit, offset]
      ),
      query(`SELECT COUNT(*) FROM app_records WHERE ${where}`, params),
    ]);

    const logs  = logsResult.rows.map(mapRow).filter(Boolean);
    const total = parseInt(countResult.rows[0].count, 10);

    return res.json({
      success: true,
      logs,
      pagination: { total, page, limit, pages: Math.ceil(total / limit) },
    });
  } catch (err: any) {
    return sendServerError(req, res, err, "getAuditLogs");
  }
};
