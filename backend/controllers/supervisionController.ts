/**
 * controllers/supervisionController.ts: supervision sessions, their RAG status, the tracker, the clinician's
 * reflection and the missed and cancelled log (TRN 01, TRN 05, TRN 08, TRN 12, TRN 13).
 */
import { Request } from "express";
import { query } from "../config/db.js";
import { ukDay, ukHour } from "../lib/clinicianCompliance.js";
import { ensureClinicianRow } from "../lib/syncClinicianStub.js";
import { clinicianFor, maySeeContent, roleOf, userIdOf } from "../lib/trainingAccess.js";
import { REFERRED_TO, changeOne, deleteOne, handle, insertOne, now, readOne, refusal, toApi, unless } from "../lib/trainingStore.js";
import {
  DAY, OPS_LEAD, RAG_OF_STATUS, REFLECTION_TYPES, STANDS, auditSession, listSessions, logOpening, mustBeSession, reflectionOf, sessionContent,
  sessionFor, sessionView,
} from "../lib/supervisions.js";
import { confirmPastSessions, markOverdueReflections, recordEmptyMonths, supervisionTracker } from "../lib/supervisionStatus.js";
import { calendarSyncStatus } from "../lib/supervisionCalendar.js";
import { DAILY_NOTICES, sendTrainingNotices, type TrainingEvent } from "../lib/trainingNotices.js";
import { leaveModule } from "../lib/leaveModule.js";
import { circulateToStarters } from "../lib/mhraAlerts.js";
import { syncCalendars } from "../integrations/microsoft/microsoft.sync.js";
import { ABSENCE_NOTICE_HOUR, TRAINING_JOB_HOUR } from "../config/trainingConfig.js";
import { safeEqualSecret } from "../lib/safeEqualSecret.js";
import { removeFile, withStoredFile } from "../lib/trainingFiles.js";
import { auditChange } from "../lib/trainingStore.js";
import { logManualOverride } from "../middleware/auditLogger.js";

const userOf = (req: Request) => (req as any).user;
const idOf = (value: any): string => String(value?._id ?? value ?? "");
const text = (value: any): boolean => /\S/.test(String(value ?? ""));

/** The session as it is now, for the user who asked. Its versions of the original come with it. */
async function sessionReply(req: Request, sessionId: string) {
  const session = await sessionFor(req, sessionId);
  const user = userOf(req);
  const view = { ...sessionView(session, user), ...sessionContent(session, user) };
  if (!maySeeContent(user)) return { session, view };
  const { rows } = await query(
    `SELECT to_jsonb(d) || jsonb_build_object('uploaded_by_name', u.full_name) AS row
       FROM supervision_documents d LEFT JOIN users u ON u.id = d.uploaded_by
      WHERE d.supervision_id = $1 AND ($2 OR d.archived_at IS NULL) ORDER BY d.version DESC`, [sessionId, roleOf(user) !== "clinician"]);
  return { session, view: { ...view, documents: rows.map((r: any) => toApi(r.row)) } };
}

/** GET /supervisors: who can be chosen as a supervisor. The user list itself is for super_admin only. */
export const listSupervisors = handle(async (_req, res) => {
  const { rows } = await query(`SELECT id AS "_id", full_name AS name FROM users WHERE is_active AND role <> 'clinician' ORDER BY full_name`);
  res.json({ supervisors: rows });
});

async function checkSupervisor(supervisorId: string): Promise<void> {
  if (!supervisorId) throw refusal(400, "This clinician has no supervisor on Tab 1: choose a supervisor");
  const { rows } = await query(`SELECT 1 FROM users WHERE id = $1 AND role <> 'clinician'`, [supervisorId]);
  if (!rows.length) throw refusal(400, "The supervisor is not a user who can supervise");
}

/** GET /supervision-tracker: each clinician's colour, the last and the next session (TRN 01), and the state of the calendar sync (TRN 02). */
export const getTracker = handle(async (req, res) => {
  const [clinicians, calendarSync] = await Promise.all([supervisionTracker(userOf(req)), calendarSyncStatus()]);
  // The colours are those of this month.
  res.json({ clinicians, total: clinicians.length, month: ukDay().slice(0, 7), calendarSync });
});

/**
 * A job of the scheduler (CRON_SECRET). The scheduler (GET) counts in UTC, so a job with an hour is called at the two
 * UTC hours that can be that hour in the UK; a call before it does nothing. A POST, by hand, runs at any time.
 */
const job = (fromHour: number, run: (req: Request, now: number) => Promise<object>) => handle(async (req, res) => {
  const expected = process.env.CRON_SECRET ? `Bearer ${process.env.CRON_SECRET}` : undefined;
  if (!safeEqualSecret(req.headers.authorization, expected)) throw refusal(401, "Unauthorized");
  const now = Date.now();
  if (req.method === "GET" && ukHour(now) < fromHour) return res.json({ success: true, skipped: `Runs from 0${fromHour}:00 UK time` });
  res.json({ success: true, ...await run(req, now) });
});

/**
 * Just after midnight in the UK: the bookings of the day that ended are marked (TRN 01, section 10 pt3), so they are not
 * amber until the daily job. That job does it again, for a night on which this one did not run.
 */
export const pastSessionsJob = job(0, async (req, now) => ({ autoConfirmed: await confirmPastSessions(req, ukDay(now)) }));

/**
 * At 06:00 UK time: a past booking that was not cancelled is attended (TRN 01, section 10 pt3), the month that ended last
 * is red for a clinician who had no session in it (TRN 01), a reflection is overdue on day 7 (TRN 05), and the reminders
 * and alerts go out (TRN 14). Running it again on the same day changes and sends nothing.
 */
export const dailyTrainingJob = job(TRAINING_JOB_HOUR, async (req, now) => ({
  autoConfirmed: await confirmPastSessions(req, ukDay(now)),
  emptyMonths: await recordEmptyMonths(req, ukDay(now)),
  reflectionsOverdue: await markOverdueReflections(req, ukDay(now)),
  alertsToStarters: await circulateToStarters(req, ukDay(now)),
  notices: await sendTrainingNotices(now, DAILY_NOTICES),
}));

/**
 * At 07:00 UK time, rule 20 (TRN 11): who has a meeting today with a clinician who is absent is told, and nobody else.
 * `calendarsNotRead`: whoever these calendars are of gets no notice, because the sync failed.
 */
export const absenceNoticeJob = job(ABSENCE_NOTICE_HOUR, async (_req, now) => ({
  absencesKnown: (await leaveModule.absencesOn(ukDay(now))) !== null,
  calendarsNotRead: (await calendarSyncStatus()).calendars.filter((c) => c.status === "failed").length,
  notices: await sendTrainingNotices(now, ["absence_meeting"]),
}));

/**
 * Every 30 minutes (TRN 02): the calendars are read. It gives no session green or red: that is for the job after
 * midnight. When a calendar cannot be read, Compliance and Training is told at once, one time for each failure. From 07:00 on
 * it also sends what rule 20 still owes: an email that was not finished, or a meeting that is new.
 */
export const calendarSyncJob = job(0, async (req, now) => {
  const sync = await syncCalendars(now, undefined, req);
  const due: TrainingEvent[] = [...(sync.failed ? ["calendar_sync_failed" as const] : []), ...(ukHour(now) >= ABSENCE_NOTICE_HOUR ? ["absence_meeting" as const] : [])];
  return { ...sync, notices: due.length ? (await sendTrainingNotices(now, due)).sent : null };
});

/** GET /supervisions */
export const listAllSessions = handle(async (req, res) => {
  res.json(await listSessions(req.query as any, userOf(req)));
});

/** GET /clinicians/:id/supervisions */
export const listClinicianSessions = handle(async (req, res) => {
  await clinicianFor(req, String(req.params.id));
  res.json(await listSessions({ clinician: String(req.params.id) }, userOf(req)));
});

/** GET /supervisions/:sessionId */
export const getSession = handle(async (req, res) => {
  const { session, view } = await sessionReply(req, String(req.params.sessionId));
  if (maySeeContent(userOf(req))) await logOpening(req, session, reflectionOf(session, userOf(req)).text ? ["notes", "reflection"] : ["notes"]);
  res.json({ session: view });
});

/** A session that is still to come can be booked or cancelled. Whether it was attended or missed is known from its day on. */
function notInTheFuture(status: string, scheduledDate: string | null): void {
  if (["attended", "missed"].includes(status) && scheduledDate && scheduledDate > ukDay()) throw refusal(409, `This session is on ${scheduledDate}, so it cannot be ${status} yet`);
}

/** POST /clinicians/:id/supervisions. The colour follows the status; another colour is a manual change, with a reason. */
export const createSession = handle(async (req, res) => {
  const clinicianId = String(req.params.id);
  const clinician = await clinicianFor(req, clinicianId);
  const { scheduledDate, type, statusReason, notes, actionItems } = req.body;
  const supervisorId = req.body.supervisorId ?? idOf(clinician.supervisor);
  await checkSupervisor(supervisorId);
  await ensureClinicianRow(clinicianId);
  const status = req.body.status ?? (scheduledDate >= ukDay() ? "booked" : "attended");
  notInTheFuture(status, scheduledDate);
  // Nobody said that a past session was attended. It counts as that, like a booking that went by, with the same marker.
  const assumed = !req.body.status && status === "attended";
  const row = await insertOne("supervisions", {
    clinician_id: clinicianId, supervisor_id: supervisorId, scheduled_date: scheduledDate, type,
    status, status_reason: statusReason ?? null, rag_status: RAG_OF_STATUS[status], auto_confirmed_at: assumed ? now() : null,
    notes: notes ?? "", legacy_fields: JSON.stringify(actionItems ? { actionItems } : {}),
    reflection_status: REFLECTION_TYPES.includes(type) ? "pending" : null,
    created_by: userIdOf(userOf(req)),
  });
  await auditSession(req, "CREATE_SUPERVISION", `Supervision of ${clinician.fullName} on ${scheduledDate} added as ${status}${assumed ? ", which nobody has confirmed" : ""}`, { after: row });
  res.status(201).json({ session: (await sessionReply(req, row.id)).view });
});

/** PUT /supervisions/:sessionId: the date, type, supervisor, notes and action items. */
export const updateSession = handle(async (req, res) => {
  const sessionId = String(req.params.sessionId);
  const session = await sessionFor(req, sessionId);
  const { scheduledDate, type, supervisorId, notes, actionItems } = req.body;
  if (scheduledDate || type) mustBeSession(session);
  if (supervisorId) await checkSupervisor(supervisorId);
  if (type && type !== "monthly" && session.has_form) throw refusal(409, "This session has a monthly form, so its type stays monthly");
  const asksForReflection = REFLECTION_TYPES.includes(type);
  // Nothing is written yet, so the question can be taken back, also after its deadline.
  const unasked = type && !asksForReflection && ["pending", "overdue"].includes(session.reflection_status)
    && !session.reflection_submitted_at && !session.reflection_text && !session.reflection_doc_name;
  // The system marked it because its day had gone by. On a day still to come it is a booking again.
  const bookedAgain = session.auto_confirmed && scheduledDate >= ukDay();
  if (scheduledDate && !bookedAgain) notInTheFuture(session.status, scheduledDate);
  const changed = await changeOne({
    table: "supervisions", where: "t.id = $1", params: [sessionId],
    set: {
      ...(scheduledDate !== undefined && { scheduled_date: scheduledDate }),
      ...(bookedAgain && { status: "booked", auto_confirmed_at: null, ...(!session.rag_manual && { rag_status: RAG_OF_STATUS.booked }) }),
      ...(type !== undefined && { type }),
      ...(supervisorId !== undefined && { supervisor_id: supervisorId }),
      ...(notes !== undefined && { notes }),
      // The clinician can already open an original that is there, so their 7 days start now.
      ...(asksForReflection && !session.reflection_status && { reflection_status: "pending", ...(session.has_original && { reflection_shared_on: ukDay() }) }),
      ...(unasked && { reflection_status: null, reflection_shared_on: null }),
      // Theirs from now on: the calendar does not cancel it, and it counts as attended once its day has gone by.
      ...((scheduledDate || type || supervisorId) && { source: "person" }),
      updated_at: now(),
    },
    merge: actionItems ? { legacy_fields: { actionItems } } : {},
  });
  if (!changed) throw refusal(404, "Session not found");
  await auditSession(req, "UPDATE_SUPERVISION", `Supervision changed: ${Object.keys(req.body).join(", ")}`, changed);
  res.json({ session: (await sessionReply(req, sessionId)).view });
});

/**
 * PATCH /supervisions/:sessionId/status. A trigger in the database writes the missed log entry (TRN 08). A colour a person
 * chose stays (TRN 01), unless the request says `resetRag`: then the colour follows the status again, which is audited as
 * the manual change it is. The colour of an entry from before Module 07 was not such a choice, so it is replaced.
 */
export const setSessionStatus = handle(async (req, res) => {
  const sessionId = String(req.params.sessionId);
  const session = await sessionFor(req, sessionId);
  const { status, statusReason, resetRag } = req.body;
  if (!["missed", "cancelled"].includes(status)) mustBeSession(session);
  if (!session.empty_month && (!session.scheduled_date || !session.type)) throw refusal(409, "This older entry has no date or type yet: add them first");
  notInTheFuture(status, session.scheduled_date);
  const chosen = session.rag_manual && session.status !== null;
  const changed = await changeOne({
    table: "supervisions", where: "t.id = $1", params: [sessionId],
    set: {
      status, status_reason: statusReason ?? null, auto_confirmed_at: null, source: "person", updated_at: now(),
      ...(!(chosen && !resetRag) && { rag_status: RAG_OF_STATUS[status], rag_manual: false }),
    },
  });
  if (!changed) throw refusal(404, "Session not found");
  await auditSession(req, "SET_SUPERVISION_STATUS",
    `Supervision marked ${status}${statusReason ? `: ${statusReason}` : ""}${chosen && !resetRag ? "; the colour set by hand stays" : ""}`, changed);
  if (chosen && resetRag) {
    await logManualOverride({
      resource: "Supervision", resourceId: sessionId, reason: "The colour set by hand was taken away; it follows the status again", req: req as any,
      before: { ragStatus: changed.before.rag_status, ragManual: true }, after: { ragStatus: changed.after.rag_status, ragManual: false, clinicianId: changed.after.clinician_id },
    });
  }
  res.json({ session: (await sessionReply(req, sessionId)).view });
});

/** PATCH /supervisions/:sessionId/rag: a colour chosen by a person. It stays, whatever the calendar says (TRN 01, TRN 02). */
export const setSessionRag = handle(async (req, res) => {
  const sessionId = String(req.params.sessionId);
  await sessionFor(req, sessionId);
  const { ragStatus, reason } = req.body;
  const changed = await changeOne({
    table: "supervisions", where: "t.id = $1", params: [sessionId], set: { rag_status: ragStatus, rag_manual: true, source: "person", updated_at: now() },
  });
  if (!changed) throw refusal(404, "Session not found");
  const { before, after } = changed;
  // Only the colour: the entry's own status says "override", as for every manual change.
  await logManualOverride({
    resource: "Supervision", resourceId: sessionId, reason, req: req as any,
    before: { ragStatus: before.rag_status, ragManual: before.rag_manual },
    after: { ragStatus: after.rag_status, ragManual: after.rag_manual, clinicianId: after.clinician_id },
  });
  res.json({ session: (await sessionReply(req, sessionId)).view });
});

/**
 * DELETE /supervisions/:sessionId, for an entry made by mistake. What is locked or is evidence stays, for a super_admin too
 * (TRN 16): an original, a submitted reflection, a form with something in it, and an entry of the missed and cancelled log.
 * The database refuses the first three as well.
 */
export const deleteSession = handle(async (req, res) => {
  const sessionId = String(req.params.sessionId);
  const session = await sessionFor(req, sessionId);
  if (session.empty_month) throw refusal(409, "The daily job would mark this month again. Mark it cancelled with the reason instead");
  if (session.reflection_status === "completed") throw refusal(409, "This session has a submitted reflection, which is locked, and cannot be deleted");
  const form = await readOne("supervision_forms", "t.supervision_id = $1", [sessionId]);
  if (form && (form.completed_at || text(form.clinical_cases) || Object.keys(form.content.answers ?? {}).length)) throw refusal(409, "This session has a supervision form and cannot be deleted");
  if (["missed", "cancelled"].includes(session.status)) throw refusal(409, `This session is in the log as ${session.status}. If that is wrong, mark it as booked or attended first`);
  // Its meeting can still be in the calendar: the next sync must not book it again.
  await query(`UPDATE calendar_meetings SET dismissed_at = now() WHERE supervision_id = $1`, [sessionId]);
  const row = await unless(REFERRED_TO, 409, "This session has a locked original document and cannot be deleted", deleteOne("supervisions", sessionId));
  if (!row) throw refusal(404, "Session not found");
  await removeFile({ storage_path: row.reflection_storage_path, bucket: row.reflection_bucket });
  await auditSession(req, "DELETE_SUPERVISION", `Supervision of ${row.scheduled_date ?? "an unknown date"} deleted`, { before: row });
  res.json({ ok: true });
});

/**
 * PUT /supervisions/:sessionId/reflection, by the clinician. The text and the lock are one change: "completed" and
 * the time are stored together with the text or not at all, and the database refuses "completed" without a text.
 */
export const saveReflection = handle(async (req, res) => {
  const sessionId = String(req.params.sessionId);
  const session = await sessionFor(req, sessionId);
  if (!session.reflection_status) throw refusal(409, "No reflection is asked for in this session");
  if (session.reflection_status === "completed") throw refusal(409, "The reflection is submitted and locked");
  const { text: written, submit } = req.body;
  const file = req.file as Express.Multer.File | undefined;
  if (submit && !text(written ?? session.reflection_text)) throw refusal(400, "Write the reflection before you submit it");
  if (written === undefined && !file && !submit) throw refusal(400, "There is nothing to save");

  const save = async (stored: Record<string, any>) => {
    const changed = await changeOne({
      table: "supervisions", where: "t.id = $1 AND t.reflection_status <> 'completed'", params: [sessionId],
      set: {
        ...(written !== undefined && { reflection_text: written }),
        ...stored,
        reflection_status: submit ? "completed" : session.reflection_status === "overdue" ? "overdue" : "in_progress",
        ...(submit && { reflection_submitted_at: now() }),
        updated_at: now(),
      },
    });
    if (!changed) throw refusal(409, "The reflection is submitted and locked");
    return changed;
  };
  const changed = file
    ? await withStoredFile(file, (f) => save({
        reflection_doc_url: f.file_url, reflection_doc_name: f.file_name, reflection_storage_path: f.storage_path, reflection_bucket: f.bucket,
      }))
    : await save({});
  if (file) await removeFile({ storage_path: changed.before.reflection_storage_path, bucket: changed.before.reflection_bucket });
  await auditSession(req, submit ? "SUBMIT_REFLECTION" : "SAVE_REFLECTION_DRAFT", submit ? "Reflection submitted and locked" : "Reflection draft saved", changed);
  res.json({ session: (await sessionReply(req, sessionId)).view });
});

/* ── Missed and cancelled log (TRN 08) ──────────────────────────────────────── */

/** The first day of a view. The year starts on 1 December (section 10 pt9). */
export function periodStart(period: string, today: string): string {
  const [year, monthNo] = today.split("-").map(Number);
  if (period === "ytd") return `${monthNo === 12 ? year : year - 1}-12-01`;
  const first = new Date(Date.UTC(year, monthNo - 1 - Number.parseInt(period, 10), 1));
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(Number(today.slice(8)), lastDay));
  return first.toISOString().slice(0, 10);
}

/**
 * GET /missed-log. An entry counts while its session is missed or cancelled. A period ends today; a session that was
 * cancelled ahead of its date is in the month it was planned for, and in the list without a period. A month without a session is in it with `emptyMonth` and no date.
 */
export const getMissedLog = handle(async (req, res) => {
  const { period, month, clinician } = req.query as Record<string, string | undefined>;
  const user = userOf(req);
  const { rows } = await query(
    `SELECT s.id AS "sessionId", s.scheduled_date::text AS date, to_char(s.empty_month, 'YYYY-MM') AS "emptyMonth", s.clinician_id AS "clinicianId", COALESCE(a.data->>'fullName', c.full_name) AS "clinicianName",
            s.supervisor_id AS "supervisorId", u.full_name AS "supervisorName", s.type, s.status, s.status_reason AS reason,
            CASE WHEN m.rebooked_supervision_id IS NULL THEN 'needs_rebooking' ELSE 'rebooked' END AS rebooking,
            m.rebooked_supervision_id AS "rebookedSessionId", n.scheduled_date::text AS "rebookedDate"
       FROM supervision_missed_log m
       JOIN supervisions s ON s.id = m.supervision_id AND s.status IN ('missed','cancelled')
       JOIN clinicians c ON c.id = s.clinician_id
       LEFT JOIN app_records a ON a.model = 'Clinician' AND a.id = s.clinician_id::text
       LEFT JOIN users u ON u.id = s.supervisor_id
       LEFT JOIN supervisions n ON n.id = m.rebooked_supervision_id
      WHERE ${STANDS}
        AND ($1::date IS NULL OR ${DAY} BETWEEN $1::date AND $5::date)
        AND ($2::text IS NULL OR to_char(${DAY}, 'YYYY-MM') = $2)
        AND ($3::uuid IS NULL OR s.clinician_id = $3::uuid)
        AND ($4::text IS NULL OR ${OPS_LEAD} = $4)
      ORDER BY ${DAY} DESC, s.id`,
    [period ? periodStart(period, ukDay()) : null, month ?? null, clinician ?? null, roleOf(user) === "ops_manager" ? userIdOf(user) : null, ukDay()]);
  res.json({ entries: rows, total: rows.length });
});

/** PUT /missed-log/:sessionId/rebooking: links the new session, or takes the link away. It is a session that takes the place of this one, so not an earlier one and not one that was not held either. */
export const setRebooking = handle(async (req, res) => {
  const sessionId = String(req.params.sessionId);
  const { rebookedSessionId } = req.body;
  const session = await sessionFor(req, sessionId);
  if (!["missed", "cancelled"].includes(session.status)) throw refusal(404, "This session is not in the missed and cancelled log");
  if (rebookedSessionId) {
    const next = rebookedSessionId === sessionId ? null : await readOne("supervisions", "t.id = $1 AND t.clinician_id = $2", [rebookedSessionId, session.clinician_id]);
    if (!next || next.empty_month) throw refusal(400, "The new session must be another session of the same clinician");
    if (!["booked", "attended"].includes(next.status)) throw refusal(400, "The new session must be booked or attended");
    if (next.scheduled_date < (session.scheduled_date ?? session.empty_month)) throw refusal(400, "The new session must not be earlier than the one it replaces");
  }
  const changed = await changeOne({
    table: "supervision_missed_log", key: ["supervision_id"], where: "t.supervision_id = $1", params: [sessionId],
    set: { rebooked_supervision_id: rebookedSessionId },
  });
  if (!changed) throw refusal(404, "This session is not in the missed and cancelled log");
  await auditChange(req, "SET_SUPERVISION_REBOOKING", "SupervisionMissedLog", {
    id: sessionId, clinicianId: session.clinician_id, ...changed,
    detail: rebookedSessionId ? "Missed session rebooked" : "Missed session needs rebooking",
  });
  res.json({ sessionId, rebookedSessionId, rebooking: rebookedSessionId ? "rebooked" : "needs_rebooking" });
});
