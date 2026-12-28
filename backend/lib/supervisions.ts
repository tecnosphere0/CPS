/**
 * lib/supervisions.ts: supervision sessions (TRN 01, TRN 05, TRN 12): finding them, which fields of one a user may
 * see, and the log of who opened what.
 */
import { Request } from "express";
import { query } from "../config/db.js";
import { REFLECTION_DAYS } from "../config/trainingConfig.js";
import { ukDay } from "./clinicianCompliance.js";
import { CALENDAR_DAY, CALENDAR_STATUS, SYNC_FAILED } from "./supervisionCalendar.js";
import { clinicianFor, maySeeContent, pick, roleOf, userIdOf } from "./trainingAccess.js";
import { auditChange, refusal, toApi } from "./trainingStore.js";

/** The types that ask the clinician for a reflection (TRN 05). */
export const REFLECTION_TYPES = ["remote", "reflection_incident"];

/** TRN 01. The documents give a cancelled session no colour (section 10 pt3), so it has none until a person gives it one. */
export const RAG_OF_STATUS: Record<string, string | null> = { booked: "amber", attended: "green", missed: "red", cancelled: null };

export interface SessionFilter {
  clinician?: string; supervisor?: string; type?: string; status?: string; rag?: string; reflection?: string; from?: string; to?: string;
  limit?: number; offset?: number;
}

/** The day a row stands on: its date, or the last day of a month that had no session. */
export const DAY = `COALESCE(s.scheduled_date, (s.empty_month + interval '1 month' - interval '1 day')::date)`;

/** In service on every day of the month that starts on `month`, by the dates on the clinician's record (`a`). */
export const IN_SERVICE = (month: string) => `(
  COALESCE(left(a.data->>'startDate', 10), '') COLLATE "C" <= to_char(${month}, 'YYYY-MM-DD')
  AND COALESCE(NULLIF(left(a.data->>'endDate', 10), ''), '9999') COLLATE "C" >= to_char(${month} + interval '1 month' - interval '1 day', 'YYYY-MM-DD'))`;
export const NO_SESSION = (clinician: string, month: string) => `NOT EXISTS (
  SELECT 1 FROM supervisions o WHERE o.clinician_id = ${clinician} AND o.scheduled_date >= ${month} AND o.scheduled_date < ${month} + interval '1 month')`;
/** Every session, and a month without one while that is still true: a session entered late or a corrected start date ends it. */
export const STANDS = `(s.empty_month IS NULL OR (${IN_SERVICE("s.empty_month")} AND ${NO_SESSION("s.clinician_id", "s.empty_month")}))`;

/** A month without a session is not a session: it has no date, form or original. */
export function mustBeSession(row: any): void {
  if (row.empty_month) throw refusal(409, "There was no session in this month. If there was one, add it with its date");
}

/**
 * TRN 05: a reflection that is asked for, not submitted, and shared this many days before `today` or earlier. A session
 * that was missed or cancelled has no deadline, and neither has one whose original was never shared.
 */
export const REFLECTION_OPEN = (today: string, days: number) => `(
  s.reflection_status IN ('pending','in_progress','overdue') AND s.reflection_shared_on <= ${today} - ${days} AND COALESCE(s.status, '') NOT IN ('missed','cancelled'))`;
/** The status today: overdue from the 7th day, also before the daily job has stored it. */
const REFLECTION_STATUS = (today: string) => `CASE WHEN ${REFLECTION_OPEN(today, REFLECTION_DAYS)} THEN 'overdue'
  WHEN s.reflection_status = 'overdue' AND s.status IN ('missed','cancelled') THEN CASE WHEN s.reflection_text ~ '\\S' THEN 'in_progress' ELSE 'pending' END
  ELSE s.reflection_status END`;

/** What a list must not load: it can hold clinical cases, and opening it is logged. */
const CONTENT_COLUMNS = `'{notes,reflection_text,legacy_fields}'::text[]`;

const FROM = `
  FROM supervisions s
  JOIN clinicians c ON c.id = s.clinician_id
  LEFT JOIN app_records a ON a.model = 'Clinician' AND a.id = s.clinician_id::text
  LEFT JOIN users u ON u.id = s.supervisor_id`;
const ROW = (today: string) => `jsonb_build_object(
    'reflection_status', ${REFLECTION_STATUS(today)},
    'reflection_overdue_on', s.reflection_shared_on + ${REFLECTION_DAYS},
    'clinician_name', COALESCE(a.data->>'fullName', c.full_name),
    'supervisor_name', COALESCE(u.full_name, CASE WHEN jsonb_typeof(s.legacy_fields->'supervisor') = 'string' THEN s.legacy_fields->>'supervisor' END),
    'empty_month', to_char(s.empty_month, 'YYYY-MM'),
    'auto_confirmed', s.auto_confirmed_at IS NOT NULL,
    'calendar_status', ${CALENDAR_STATUS(today)},
    'calendar_day', ${CALENDAR_DAY},
    'calendar_failed', s.status = 'booked' AND ${SYNC_FAILED("s.supervisor_id")},
    'has_notes', s.notes ~ '\\S',
    'has_form', EXISTS (SELECT 1 FROM supervision_forms f WHERE f.supervision_id = s.id),
    'form_completed_at', (SELECT f.completed_at FROM supervision_forms f WHERE f.supervision_id = s.id),
    'has_original', EXISTS (SELECT 1 FROM supervision_documents d WHERE d.supervision_id = s.id AND d.archived_at IS NULL))`;
/** The ops manager of the clinician, as an id or, in older records, an object. */
export const OPS_LEAD = `COALESCE(a.data#>>'{opsLead,_id}', a.data->>'opsLead')`;

/** Sessions, the latest first. An ops_manager gets those of their own staff. */
export async function listSessions(filter: SessionFilter, user: any): Promise<{ sessions: any[]; total: number }> {
  const params: any[] = [ukDay()];
  const where: string[] = [STANDS];
  // workforce does not see the reflections, so it cannot search on them either.
  if (filter.reflection && roleOf(user) === "workforce") throw refusal(403, "Access denied");
  const add = (condition: string, value: any) => { if (value) where.push(condition.replace("?", () => `$${params.push(value)}`)); };
  add("s.clinician_id = ?", filter.clinician);
  add("s.supervisor_id = ?", filter.supervisor);
  add("s.type = ?", filter.type);
  add("s.status = ?", filter.status);
  add("s.rag_status = ?", filter.rag);
  add(`${REFLECTION_STATUS("$1::date")} = ?`, filter.reflection);
  add(`${DAY} >= ?`, filter.from);
  add(`${DAY} <= ?`, filter.to);
  if (roleOf(user) === "ops_manager") add(`${OPS_LEAD} = ?`, userIdOf(user));
  const matching = `${FROM} WHERE ${where.join(" AND ")}`;
  const [rows, count] = await Promise.all([
    query(
      `SELECT to_jsonb(s) - ${CONTENT_COLUMNS} || ${ROW("$1::date")} AS row ${matching}
        ORDER BY ${DAY} DESC NULLS LAST, s.created_at DESC, s.id
        LIMIT ${filter.limit ?? "NULL"} OFFSET ${filter.offset ?? 0}`, params),
    // $1 is named here because not every condition uses it, and a parameter without a type is refused.
    query(`SELECT count(*)::int AS n ${matching} AND $1::date IS NOT NULL`, params),
  ]);
  return { sessions: rows.rows.map((r: any) => sessionView(r.row, user)), total: count.rows[0].n };
}

/** The session, if this user may see it, with its content. What goes out is decided by sessionView and sessionContent. */
export async function sessionFor(req: Request, sessionId: string): Promise<any> {
  const { rows } = await query(`SELECT to_jsonb(s) || ${ROW("$2::date")} AS row ${FROM} WHERE s.id = $1`, [sessionId, ukDay()]);
  if (!rows[0]) throw refusal(404, "Session not found");
  await clinicianFor(req, rows[0].row.clinician_id);
  return rows[0].row;
}

const WORKFORCE_FIELDS = ["_id", "clinicianId", "clinicianName", "supervisorId", "supervisorName", "scheduledDate", "emptyMonth", "type", "status", "ragStatus", "ragManual",
  "autoConfirmed", "calendarStatus", "calendarDay", "calendarFailed"];
const OPS_FIELDS = [...WORKFORCE_FIELDS, "statusReason", "reflectionStatus", "reflectionSharedOn", "reflectionOverdueOn"];
const FULL_FIELDS = [...OPS_FIELDS, "reflectionSubmittedAt", "hasNotes", "hasForm", "formCompletedAt", "hasOriginal", "createdAt", "updatedAt"];

/** A session without its content: no notes, no action items and no reflection for anyone. */
export function sessionView(row: any, user: any): any {
  const role = roleOf(user);
  return pick(toApi(row), role === "workforce" ? WORKFORCE_FIELDS : role === "ops_manager" ? OPS_FIELDS : FULL_FIELDS);
}

/** The reflection. A draft is only for the clinician who writes it; others read it once it is submitted. */
export const reflectionOf = (row: any, user: any): any => {
  const readable = row.reflection_status === "completed" || roleOf(user) === "clinician";
  return {
    status: row.reflection_status, sharedOn: row.reflection_shared_on, submittedAt: row.reflection_submitted_at,
    text: readable ? row.reflection_text : null, fileName: readable ? row.reflection_doc_name : null,
  };
};

/** The content of a session, for a role that may read it. `legacyFields` is what the earlier log held that has no field here. */
export function sessionContent(row: any, user: any): any {
  if (!maySeeContent(user)) return {};
  const { actionItems, ...legacyFields } = row.legacy_fields ?? {};
  return { notes: row.notes, actionItems: actionItems ?? [], legacyFields, reflection: reflectionOf(row, user) };
}

/** TRN 12: an opening is on record before anything is sent. */
export async function logOpening(
  req: Request, session: any, items: Array<"notes" | "form" | "original" | "reflection">,
  { documentId = null, download = false }: { documentId?: string | null; download?: boolean } = {},
): Promise<void> {
  await query(
    `INSERT INTO supervision_access_log (user_id, clinician_id, supervision_id, document_id, item, action)
     SELECT $1::uuid, $2::uuid, $3::uuid, $4::uuid, item, $6 FROM unnest($5::text[]) item`,
    [userIdOf((req as any).user), session.clinician_id, session.id, documentId, items, download ? "download" : "open"]);
}

/** The audit entry of a session. The text of a reflection is in it once it is submitted; a draft is its writer's own. */
export function auditSession(req: Request, action: string, detail: string, { before, after }: { before?: any; after?: any }): Promise<void> {
  const shown = (row: any) => (row?.reflection_text && row.reflection_status !== "completed"
    ? { ...row, reflection_text: `(a draft of ${row.reflection_text.length} characters)` } : row);
  const row = after ?? before;
  return auditChange(req, action, "Supervision", { id: row.id, clinicianId: row.clinician_id, detail, before: shown(before), after: shown(after) });
}
