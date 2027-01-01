import { Request, Response } from "express";
import { query } from "../config/db.js";
import { LEAVE_STATUSES } from "../config/rotaConfig.js";
import { ok, replyHandler } from "../lib/apiReply.js";
import { toDateOnly } from "../lib/dateOnly.js";
import { SQL_CLIENT_NAME, SQL_PRACTICE_JOINS, SQL_PRACTICE_NAME } from "../lib/sqlJoins.js";
import { logAudit } from "../middleware/auditLogger.js";

/**
 * GET /api/v1/external/rota?from=&to=&client_id=&page=&page_size= — ROT 14, one page at a time. The fields are listed one by one, so that a column that is
 * added to the shifts is never given away: no contact details, no GPhC number, and not why somebody is off.
 */
export const getExternalRota = replyHandler(async (req: Request, res: Response) => {
  const { from, to, client_id, page, page_size } = req.query as any;
  const inRange = `s.date BETWEEN $1::date AND $2::date AND ($3::text IS NULL OR s.client_id = $3)`;
  const total: number = (await query(`SELECT COUNT(*)::int AS n FROM shifts s WHERE ${inRange}`, [from, to, client_id || null])).rows[0].n;
  const { rows } = await query(
    `SELECT DISTINCT ON (s.date, s.start_time, s.id) s.id, s.date, s.status, s.booking_status, s.hours,
            ${SQL_CLIENT_NAME("s.client_id")} AS client, ${SQL_PRACTICE_NAME} AS practice,
            COALESCE(cr.data->>'fullName', cr.data->>'name', c.full_name) AS clinician_name, cr.data->>'clinicianType' AS clinician_type
       FROM (SELECT * FROM shifts s WHERE ${inRange} ORDER BY s.date, s.start_time, s.id LIMIT $4 OFFSET $5) s
       LEFT JOIN clinicians c ON c.id::text = s.clinician_id
       LEFT JOIN app_records cr ON cr.model = 'Clinician' AND s.clinician_id IN (cr.id, cr.data->>'user')
       ${SQL_PRACTICE_JOINS("s.practice_id")}
      ORDER BY s.date, s.start_time, s.id`,
    [from, to, client_id || null, page_size, (page - 1) * page_size]
  );
  const isAbsent = (r: any) => (LEAVE_STATUSES as readonly string[]).includes(r.status);
  const shifts = rows.map((r: any) => ({
    date: toDateOnly(r.date),
    client: r.client,
    practice: r.practice,
    clinician_name: r.clinician_name,
    clinician_type: r.clinician_type || null,
    hours: isAbsent(r) ? 0 : r.hours != null ? Number(r.hours) : null,
    status: isAbsent(r) ? "absent"
      : ["working", "cover"].includes(r.status) ? r.booking_status : r.status,
  }));
  await logAudit(req as any, "EXTERNAL_READ_ROTA", "Rota", {
    detail: `${(req as any).serviceAccount} read ${shifts.length} shifts from ${from} to ${to}`,
    after: { service_account: (req as any).serviceAccount, from, to, client_id: client_id || null, page, shifts: shifts.length },
  });
  return ok(res, { from, to, total, page, page_size, pages: Math.ceil(total / page_size), shifts });
});
