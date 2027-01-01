/**
 * lib/calendarBookings.ts: the bookings that follow from the meetings in a supervisor's calendar (TRN 02).
 *
 * A supervision meeting to come gives the clinician a booked, amber session, or moves the one that is there. The sync
 * never marks a session attended or missed, never gives green or red, and never changes a status, a colour or a day
 * that a person set:
 *   a meeting without a session   books one (`source` = "calendar"), when it is in the calendar of the supervisor on Tab 1
 *   the meeting moves             the booking moves with it, as long as it is still on the day it was seen with
 *   the meeting is cancelled      a booking the sync made is cancelled, and booked again when the meeting comes back; a
 *                                 person's booking stays, and is shown as "cancelled in the calendar"
 * A change by a person makes the booking theirs (`source` = "person").
 *
 * PROVISIONAL, because the documents do not say how a supervision is told from another one-to-one:
 *   - only the calendar of the clinician's own supervisor books. A meeting with anybody else is kept for rule 20 only;
 *   - one booking in a month: with a weekly one-to-one the first meeting of the month is the supervision;
 *   - a past meeting books nothing. The tracker shows it, and somebody can record the session.
 */
import { query } from "../config/db.js";
import { RAG_OF_STATUS } from "./supervisions.js";

export interface CalendarChange { action: "booked" | "moved" | "cancelled" | "booked_again"; before: any | null; after: any }

const SAME_MONTH = (a: string, b: string) => `date_trunc('month', ${a}) = date_trunc('month', ${b})`;
/** A meeting that is in the calendar, from today on, and has no session. */
const OPEN = (m: string) => `${m}.supervisor_id = $1 AND ${m}.removed_at IS NULL AND ${m}.dismissed_at IS NULL AND ${m}.supervision_id IS NULL AND ${m}.day >= $2::date`;
const HAS_MEETING = `EXISTS (SELECT 1 FROM calendar_meetings k WHERE k.supervision_id = s.id AND k.removed_at IS NULL)`;
const SESSION_THAT_DAY = `EXISTS (SELECT 1 FROM supervisions o WHERE o.clinician_id = m.clinician_id AND o.scheduled_date = m.day)`;
/** The month of the meeting has a supervision that is booked or was held. */
const MONTH_HAS_ONE = `EXISTS (SELECT 1 FROM supervisions o WHERE o.clinician_id = m.clinician_id AND o.type = 'monthly' AND o.status IN ('booked','attended') AND ${SAME_MONTH("o.scheduled_date", "m.day")})`;
/** Nothing was written in it. */
const UNUSED = `s.notes !~ '\\S' AND s.reflection_text IS NULL AND NOT EXISTS (SELECT 1 FROM supervision_forms f WHERE f.supervision_id = s.id)
  AND NOT EXISTS (SELECT 1 FROM supervision_documents d WHERE d.supervision_id = s.id)`;

/** Brings the bookings of one supervisor in line with the meetings that were just read. The caller makes it one transaction (inTransaction). */
export async function bookFromCalendar(supervisorId: string, today: string): Promise<CalendarChange[]> {
  const changes: CalendarChange[] = [];
  const keep = (action: CalendarChange["action"], rows: any[]) => changes.push(...rows.map(({ before, after }) => ({ action, before: before ?? null, after })));
  /** The sync moved these. Every meeting they had knows that, also one that is gone: otherwise it looks as if a person did it. */
  const movedBySync = (rows: any[]) => query(
    `UPDATE calendar_meetings m SET session_day = s.scheduled_date FROM supervisions s WHERE s.id = m.supervision_id AND s.id = ANY($1::uuid[])`, [rows.map((r) => r.after.id)]);

  /** A session and a meeting of the same day belong together, whoever recorded the session. */
  const link = async () => {
    await query(
      `UPDATE calendar_meetings m SET supervision_id = s.id, session_day = m.day FROM supervisions s
        WHERE m.supervisor_id = $1 AND m.supervision_id IS NULL AND m.removed_at IS NULL
          AND s.clinician_id = m.clinician_id AND s.supervisor_id = m.supervisor_id AND s.scheduled_date = m.day AND s.status IS NOT NULL`, [supervisorId]);
    await query(
      `UPDATE calendar_meetings m SET session_day = m.day FROM supervisions s
        WHERE m.supervisor_id = $1 AND m.removed_at IS NULL AND s.id = m.supervision_id AND s.scheduled_date = m.day AND m.session_day IS DISTINCT FROM m.day`, [supervisorId]);
  };
  await link();

  // The meeting is on another day: the booking goes with it, unless a person moved it or that day has a session already.
  // One the sync had cancelled is booked again when its meeting is back.
  const followed = await query(
    `WITH target AS (
       SELECT DISTINCT ON (s.id) s.id, m.day FROM calendar_meetings m JOIN supervisions s ON s.id = m.supervision_id
        WHERE m.supervisor_id = $1 AND s.supervisor_id = $1 AND m.removed_at IS NULL AND m.day >= $2::date
          AND ((s.status = 'booked' AND m.day <> s.scheduled_date AND m.session_day = s.scheduled_date AND NOT ${SESSION_THAT_DAY}
                AND NOT EXISTS (SELECT 1 FROM calendar_meetings k WHERE k.supervision_id = s.id AND k.removed_at IS NULL AND k.day = s.scheduled_date))
            OR (s.status = 'cancelled' AND s.source = 'calendar' AND NOT ${MONTH_HAS_ONE}))
        ORDER BY s.id, m.day, m.starts_at)
     UPDATE supervisions t SET scheduled_date = target.day, status = 'booked', status_reason = NULL,
            rag_status = CASE WHEN t.rag_manual THEN t.rag_status ELSE $3 END, updated_at = now()
       FROM target, supervisions earlier
      WHERE t.id = target.id AND earlier.id = t.id AND t.status = earlier.status AND t.scheduled_date = earlier.scheduled_date
      RETURNING to_jsonb(earlier) AS before, to_jsonb(t) AS after`, [supervisorId, today, RAG_OF_STATUS.booked]);
  keep("moved", followed.rows.filter((r: any) => r.before.status === "booked"));
  keep("booked_again", followed.rows.filter((r: any) => r.before.status !== "booked"));
  await movedBySync(followed.rows);
  await link();

  // A meeting without a session, and in the same month one booking without a meeting: it is the same supervision, on
  // another day (an appointment that was made anew, or a booking recorded here with another day). A person's booking
  // moves only when there is no doubt: one booking and one meeting.
  const matched = await query(
    `WITH spare AS (
       SELECT s.id, s.clinician_id, s.scheduled_date, s.source, count(*) OVER (PARTITION BY s.clinician_id, date_trunc('month', s.scheduled_date)) AS bookings
         FROM supervisions s
        WHERE s.supervisor_id = $1 AND s.status = 'booked' AND s.type = 'monthly' AND s.scheduled_date >= $2::date AND NOT ${HAS_MEETING}
          AND NOT EXISTS (SELECT 1 FROM calendar_meetings k WHERE k.supervision_id = s.id AND k.session_day <> s.scheduled_date)
     ), open AS (
       SELECT m.event_id, m.clinician_id, m.day, count(*) OVER month AS meetings, row_number() OVER (month ORDER BY m.starts_at, m.event_id) AS nth
         FROM calendar_meetings m WHERE ${OPEN("m")} AND NOT ${SESSION_THAT_DAY} WINDOW month AS (PARTITION BY m.clinician_id, date_trunc('month', m.day))
     ), pair AS (
       SELECT spare.id, open.event_id, open.clinician_id, open.day FROM spare JOIN open ON open.clinician_id = spare.clinician_id AND ${SAME_MONTH("open.day", "spare.scheduled_date")}
        WHERE spare.bookings = 1 AND open.nth = 1 AND (spare.source = 'calendar' OR open.meetings = 1)
     ), linked AS (
       UPDATE calendar_meetings m SET supervision_id = pair.id, session_day = pair.day FROM pair
        WHERE m.supervisor_id = $1 AND m.event_id = pair.event_id AND m.clinician_id = pair.clinician_id)
     UPDATE supervisions t SET scheduled_date = pair.day, updated_at = now() FROM pair, supervisions earlier
      WHERE t.id = pair.id AND earlier.id = t.id AND t.status = 'booked' RETURNING to_jsonb(earlier) AS before, to_jsonb(t) AS after`, [supervisorId, today]);
  keep("moved", matched.rows);
  await movedBySync(matched.rows);

  const cancelled = await query(
    `UPDATE supervisions t SET status = 'cancelled', status_reason = 'The meeting was cancelled in the supervisor''s calendar', rag_status = NULL, updated_at = now()
       FROM supervisions s
      WHERE t.id = s.id AND t.status = 'booked' AND t.source = 'calendar' AND s.supervisor_id = $1 AND s.scheduled_date >= $2::date
        AND EXISTS (SELECT 1 FROM calendar_meetings k WHERE k.supervision_id = s.id) AND NOT ${HAS_MEETING} AND ${UNUSED}
      RETURNING to_jsonb(s) AS before, to_jsonb(t) AS after`, [supervisorId, today]);
  keep("cancelled", cancelled.rows);

  const booked = await query(
    `INSERT INTO supervisions AS t (clinician_id, supervisor_id, scheduled_date, type, status, rag_status, source)
     SELECT DISTINCT ON (m.clinician_id, date_trunc('month', m.day)) m.clinician_id, $1, m.day, 'monthly', 'booked', $3, 'calendar'
       FROM calendar_meetings m JOIN app_records a ON a.model = 'Clinician' AND a.id = m.clinician_id::text
      WHERE ${OPEN("m")} AND NOT ${SESSION_THAT_DAY}
        AND COALESCE(a.data#>>'{supervisor,_id}', a.data->>'supervisor') = $1::text
        AND COALESCE(NULLIF(left(a.data->>'endDate', 10), ''), '9999') COLLATE "C" >= to_char(m.day, 'YYYY-MM-DD')
        AND NOT ${MONTH_HAS_ONE}
      ORDER BY m.clinician_id, date_trunc('month', m.day), m.starts_at, m.event_id
     RETURNING to_jsonb(t) AS after`, [supervisorId, today, RAG_OF_STATUS.booked]);
  keep("booked", booked.rows);
  await link();
  return changes;
}
