/**
 * lib/supervisionStatus.ts: a clinician's supervision status (TRN 01), the bookings that went by, the months that ended
 * without a session (TRN 01, TRN 08), and the reflections that are overdue (TRN 05).
 *
 * A clinician's colour is the status of their session in the current calendar month, in the UK:
 *   attended   green, also when the system marked it: see confirmPastSessions
 *   booked     amber, also when its day has gone by and nobody has marked it yet, and when it came from a calendar (TRN 02)
 *   missed     red
 *   cancelled  no colour
 * With more than one session in the month the first of these that fits counts: so a missed session that is booked again is
 * amber, and a further booking does not take the green away. A colour a person gave a session, with a reason, counts
 * instead of its status, until a session on a later day is attended. Earlier months are history and never colour this one.
 *
 * PROVISIONAL: a month that ended without any session is red (section 10 pt3), and it can only be seen once it is over. So
 * it stays red until the new month has a session. A clinician with neither has no colour.
 */
import { Request } from "express";
import { query } from "../config/db.js";
import { REFLECTION_DAYS } from "../config/trainingConfig.js";
import Clinician from "../models/Clinician.js";
import { isCurrentClinician, ukDay } from "./clinicianCompliance.js";
import { isOwnStaff } from "./complianceAccess.js";
import { leaveModule } from "./leaveModule.js";
import { CALENDAR_DAY, CALENDAR_STATUS, SYNC_FAILED, UNRECORDED_MEETING } from "./supervisionCalendar.js";
import { DAY, IN_SERVICE, NO_SESSION, RAG_OF_STATUS, REFLECTION_OPEN, STANDS } from "./supervisions.js";
import { ensureClinicianRow } from "./syncClinicianStub.js";
import { isUuid } from "./tableStore.js";
import { roleOf } from "./trainingAccess.js";
import { auditChange } from "./trainingStore.js";

const SUPERVISOR = `COALESCE(a.data#>>'{supervisor,_id}', a.data->>'supervisor')`;

const currentClinicians = async (today: string): Promise<any[]> =>
  (await (Clinician as any).find({}).lean()).filter((c: any) => isUuid(c._id) && isCurrentClinician(c, today));

/** The first of a clinician's rows that fit, without anything written about the session. */
const first = (which: string, order: string) => `(
  SELECT jsonb_build_object('_id', s.id, 'scheduledDate', s.scheduled_date, 'emptyMonth', to_char(s.empty_month, 'YYYY-MM'),
                            'type', s.type, 'status', s.status, 'ragStatus', s.rag_status, 'ragManual', s.rag_manual,
                            'autoConfirmed', s.auto_confirmed_at IS NOT NULL, 'source', s.source, 'calendarStatus', ${CALENDAR_STATUS("$2::date")}, 'calendarDay', ${CALENDAR_DAY})
    FROM supervisions s
   WHERE s.clinician_id = a.id::uuid AND ${STANDS} AND ${which}
   ORDER BY ${order} LIMIT 1)`;
const EARLIEST = `${DAY}, s.created_at`;
const LATEST = `${DAY} DESC, s.created_at DESC`;

const MONTH = `date_trunc('month', $2::date)`;
/**
 * The session of this month that gives the colour, or else the month before when it ended without one. An entry of the
 * earlier log has no status: its colour meant something else, so it is never counted.
 */
const THIS_MONTH = `s.status IS NOT NULL AND s.rag_status IS NOT NULL
  AND ((s.scheduled_date >= ${MONTH} AND s.scheduled_date < ${MONTH} + interval '1 month') OR s.empty_month = ${MONTH} - interval '1 month')`;
const COUNTS_FIRST = `(s.empty_month IS NOT NULL), CASE WHEN s.rag_manual OR s.status = 'attended' THEN 1 WHEN s.status = 'booked' THEN 2 ELSE 3 END,
  ${DAY} DESC, s.rag_manual DESC, s.created_at DESC`;
/** Entries of the log from before Module 07, which did not record attendance. They are shown as that, and not as "nothing". */
const OLDER_ENTRIES = `(SELECT jsonb_build_object('count', count(*), 'last', max(s.scheduled_date)) FROM supervisions s WHERE s.clinician_id = a.id::uuid AND s.status IS NULL HAVING count(*) > 0)`;

const COUNT = (which: string) => `(SELECT count(*)::int FROM supervisions s WHERE s.clinician_id = a.id::uuid AND ${which})`;

/**
 * The tracker: every current clinician, or an ops_manager's own staff, with their colour and where it comes from.
 * `autoConfirmed` counts the sessions that are green because the system marked them, `toConfirm` the past bookings it
 * did not mark; both wait for a person. `calendarFailed` = the record is flagged: its supervisor's calendar cannot be read.
 */
export async function supervisionTracker(user: any, today: string = ukDay()): Promise<any[]> {
  const ids = (await currentClinicians(today))
    .filter((c) => roleOf(user) !== "ops_manager" || isOwnStaff(c, user)).map((c) => c._id);
  const { rows } = await query(
    `SELECT a.id AS "clinicianId", a.data->>'fullName' AS "clinicianName", u.id AS "supervisorId", u.full_name AS "supervisorName",
            ${first(THIS_MONTH, COUNTS_FIRST)} AS "ragFrom",
            ${first(`s.status IS NOT NULL AND ${DAY} <= $2::date`, LATEST)} AS "lastSession",
            ${first(`s.status = 'booked' AND s.scheduled_date >= $2::date`, EARLIEST)} AS "nextSession",
            ${OLDER_ENTRIES} AS "olderEntries",
            ${COUNT("s.status = 'booked' AND s.scheduled_date < $2::date")} AS "toConfirm", ${COUNT("s.auto_confirmed_at IS NOT NULL")} AS "autoConfirmed",
            (SELECT max(s.status_changed_at) FROM supervisions s WHERE s.clinician_id = a.id::uuid) AS "lastChangeAt",
            (${SYNC_FAILED("u.id")} OR ${COUNT(`s.status = 'booked' AND ${SYNC_FAILED("s.supervisor_id")}`)} > 0) AS "calendarFailed",
            ${UNRECORDED_MEETING("a.id::uuid", "$2::date")} AS "unrecordedMeeting"
       FROM app_records a LEFT JOIN users u ON u.id::text = ${SUPERVISOR}
      WHERE a.model = 'Clinician' AND a.id = ANY($1::text[])
      ORDER BY lower(a.data->>'fullName'), a.id`, [ids, today]);
  return rows.map(({ ragFrom, ...row }: any) => ({ ...row, ragStatus: ragFrom?.ragStatus ?? null, ragFrom }));
}

/**
 * Section 10 pt3 (decided): a past booking that was not cancelled is green by itself. A job just after midnight marks it attended,
 * with `auto_confirmed_at`, so everyone sees that no person has confirmed it and a missed session is not green unseen.
 * It goes by the booking recorded here, not by a calendar. Marking the session, as attended too, takes the marker away.
 *
 * Not marked, so still amber and in `toConfirm`, because the calendar is a reason to ask first (TRN 02):
 *   - the meeting was moved or cancelled in the supervisor's calendar: the booking was not simply "not cancelled";
 *   - the calendar cannot be read: the last known status is kept until it can;
 *   - the booking came from the calendar and no person has touched it: a meeting is not proof of attendance, and a green
 *     that rests on a meeting alone is what TRN 02 rules out.
 * A colour a person gave stays.
 */
export async function confirmPastSessions(req: Request, today: string = ukDay()): Promise<number> {
  const { rows } = await query(
    `WITH past AS (
       SELECT s.* FROM supervisions s LEFT JOIN app_records a ON a.model = 'Clinician' AND a.id = s.clinician_id::text
        WHERE s.status = 'booked' AND s.source = 'person' AND s.scheduled_date < $1::date
          AND COALESCE(NULLIF(left(a.data->>'endDate', 10), ''), '9999') COLLATE "C" >= to_char(s.scheduled_date, 'YYYY-MM-DD')
          AND NOT ${SYNC_FAILED("s.supervisor_id")} AND COALESCE(${CALENDAR_STATUS("$1::date")}, '') NOT IN ('moved','removed')
        FOR UPDATE OF s)
     UPDATE supervisions t SET status = 'attended', rag_status = CASE WHEN t.rag_manual THEN t.rag_status ELSE $2 END, auto_confirmed_at = now(), updated_at = now()
       FROM past WHERE t.id = past.id RETURNING to_jsonb(past) AS before, to_jsonb(t) AS after`, [today, RAG_OF_STATUS.attended]);
  const shown = ({ id, scheduled_date, status, rag_status, rag_manual, auto_confirmed_at }: any) => ({ id, scheduled_date, status, rag_status, rag_manual, auto_confirmed_at });
  for (const { before, after } of rows) {
    await auditChange(req, "AUTO_CONFIRM_SUPERVISION", "Supervision", {
      id: after.id, clinicianId: after.clinician_id, before: shown(before), after: shown(after),
      detail: `System: the session booked for ${after.scheduled_date} went by and was not cancelled. Nobody has confirmed it`,
    });
  }
  return rows.length;
}

/** The first and the last day of the month before the one `today` is in. */
export function lastEndedMonth(today: string): { from: string; to: string } {
  const [year, month] = today.split("-").map(Number);
  const day = (...date: [number, number, number]) => new Date(Date.UTC(...date)).toISOString().slice(0, 10);
  return { from: day(year, month - 2, 1), to: day(year, month - 1, 0) };
}

/** The months to look at: the one that ended last, and before it each one since the last that was looked at, at most a year of them. */
async function monthsToCheck(last: string): Promise<string[]> {
  const { rows } = await query(
    `SELECT to_char(m, 'YYYY-MM-DD') AS month
       FROM generate_series((SELECT LEAST(COALESCE(max(month) + interval '1 month', $1::date), $1::date) FROM supervision_months_checked), $1::date, interval '1 month') m
      WHERE m > $1::date - interval '1 year' ORDER BY m`, [last]);
  return rows.map((r: any) => r.month);
}

/**
 * Marks the month that ended last as missed for each clinician who had no session in it, and any month before it that was
 * passed over because the job did not run. The daily job calls this; a second call finds nothing left to mark. Nobody is told here: lib/trainingNotices.ts sends the alert (TRN 14).
 *
 * PROVISIONAL, because the documents do not say it (all of it leans away from a red that is not deserved):
 *   - only a clinician who was in service for the whole month. One who started or left during it is not red for it: how
 *     much of a month asks for a session is not written anywhere. Their own month shows "no session" meanwhile. Without a
 *     start date they are taken to have been, except someone still in onboarding, who has not started;
 *   - a session of any type and in any status keeps a month from being empty, so also a cancelled one, and an entry of
 *     the earlier log;
 *   - leave of the whole month excuses it. Only Module 08 knows about leave, and until it is built the reason says that
 *     leave was not checked. A person can then mark the month cancelled, with the reason.
 */
export async function recordEmptyMonths(req: Request, today: string = ukDay()): Promise<{ month: string; marked: number; leaveChecked: boolean }> {
  const last = lastEndedMonth(today).from;
  const started = (await currentClinicians(today)).filter((c) => c.status !== "onboarding" || c.startDate).map((c) => c._id);
  let [marked, leaveChecked] = [0, true];
  for (const month of await monthsToCheck(last)) {
    const result = await recordEmptyMonth(req, month, started);
    marked += result.marked;
    leaveChecked &&= result.leaveChecked;
    await query(`INSERT INTO supervision_months_checked (month) VALUES ($1) ON CONFLICT (month) DO UPDATE SET checked_at = now()`, [month]);
  }
  return { month: last.slice(0, 7), marked, leaveChecked };
}

async function recordEmptyMonth(req: Request, from: string, started: string[]): Promise<{ marked: number; leaveChecked: boolean }> {
  const to = new Date(Date.UTC(Number(from.slice(0, 4)), Number(from.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const { rows } = await query(
    `SELECT a.id, a.data->>'fullName' AS name, u.id AS supervisor
       FROM app_records a LEFT JOIN users u ON u.id::text = ${SUPERVISOR}
      WHERE a.model = 'Clinician' AND a.id = ANY($1::text[]) AND ${IN_SERVICE("$2::date")} AND ${NO_SESSION("a.id::uuid", "$2::date")}
        AND NOT EXISTS (SELECT 1 FROM supervisions e WHERE e.clinician_id = a.id::uuid AND e.empty_month = $2::date)`, [started, from]);

  const onLeave = await leaveModule.absentThroughout(rows.map((c: any) => c.id), from, to);
  const named = new Date(from).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
  const reason = `No supervision was recorded in ${named}.${onLeave ? "" : " Leave was not checked."}`;
  let marked = 0;
  for (const clinician of rows.filter((c: any) => !onLeave?.includes(c.id))) {
    await ensureClinicianRow(clinician.id);
    const inserted = await query(
      `INSERT INTO supervisions AS t (clinician_id, supervisor_id, empty_month, type, status, status_reason, rag_status)
       VALUES ($1, $2, $3, 'monthly', 'missed', $4, $5) ON CONFLICT (clinician_id, empty_month) DO NOTHING RETURNING to_jsonb(t) AS row`,
      [clinician.id, clinician.supervisor, from, reason, RAG_OF_STATUS.missed]);
    const row = inserted.rows[0]?.row;
    if (!row) continue; // another server was first
    marked++;
    await auditChange(req, "RECORD_EMPTY_SUPERVISION_MONTH", "Supervision", {
      id: row.id, clinicianId: clinician.id, detail: `System: ${clinician.name} had no supervision in ${named}`, after: row,
    });
  }
  return { marked, leaveChecked: onLeave !== null };
}

/** TRN 05: stores "overdue" from day 7. The screens already show it without this; here it gets its audit entry. */
export async function markOverdueReflections(req: Request, today: string = ukDay()): Promise<number> {
  const { rows } = await query(
    `WITH late AS (SELECT s.id, s.reflection_status FROM supervisions s WHERE s.reflection_status <> 'overdue' AND ${REFLECTION_OPEN("$1::date", REFLECTION_DAYS)} FOR UPDATE)
     UPDATE supervisions t SET reflection_status = 'overdue', updated_at = now() FROM late WHERE t.id = late.id
     RETURNING t.id, t.clinician_id, late.reflection_status AS earlier, t.reflection_shared_on::text AS shared_on`, [today]);
  for (const row of rows) {
    await auditChange(req, "MARK_REFLECTION_OVERDUE", "Supervision", {
      id: row.id, clinicianId: row.clinician_id, detail: `System: reflection not submitted within ${REFLECTION_DAYS} days`,
      before: { reflection_status: row.earlier }, after: { reflection_status: "overdue", reflection_shared_on: row.shared_on },
    });
  }
  return rows.length;
}
