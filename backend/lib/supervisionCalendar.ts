/**
 * lib/supervisionCalendar.ts: what the supervisors' calendars say about the sessions recorded here (TRN 02).
 *
 * A meeting to come gives a booking (lib/calendarBookings.ts). Whether a session was attended or missed never comes from a
 * calendar: it confirms a recorded session, or contradicts it, and then a person decides. The meetings come from integrations/microsoft; while that is not connected every answer here is "nothing known".
 */
import { query } from "../config/db.js";
import { CALENDAR_DAYS, calendarDriver } from "../integrations/microsoft/microsoft.config.js";

/** The last attempt to read this supervisor's calendar failed. */
export const SYNC_FAILED = (supervisor: string) =>
  `EXISTS (SELECT 1 FROM supervisor_calendar_sync y WHERE y.supervisor_id = ${supervisor} AND y.status = 'failed')`;

const MEETING = (which: string) =>
  `EXISTS (SELECT 1 FROM calendar_meetings k WHERE k.supervisor_id = s.supervisor_id AND k.clinician_id = s.clinician_id AND ${which})`;

/**
 * What the calendar last said about session `s`; NULL when the supervisor's calendar is not read.
 *   in_calendar  there is a meeting with the clinician on that day
 *   moved        the meeting it was seen with is on another day now
 *   removed      that meeting is cancelled or gone
 *   not_found    a booking for which no meeting was seen, which can be right: a session need not be in the calendar
 */
export const CALENDAR_STATUS = (today: string) => `(CASE
  WHEN s.status IS NULL OR s.scheduled_date IS NULL OR NOT EXISTS (SELECT 1 FROM supervisor_calendar_sync y WHERE y.supervisor_id = s.supervisor_id AND y.last_success_at IS NOT NULL) THEN NULL
  WHEN ${MEETING("k.day = s.scheduled_date AND k.removed_at IS NULL")} THEN 'in_calendar'
  WHEN ${MEETING("k.supervision_id = s.id AND k.removed_at IS NULL")} THEN 'moved'
  WHEN ${MEETING("k.supervision_id = s.id")} THEN 'removed'
  WHEN s.status = 'booked' AND s.scheduled_date BETWEEN ${today} - ${CALENDAR_DAYS.back - 1} AND ${today} + ${CALENDAR_DAYS.ahead - 1} THEN 'not_found' END)`;
/** The day a moved meeting is on now. */
export const CALENDAR_DAY = `(SELECT min(k.day) FROM calendar_meetings k WHERE k.supervision_id = s.id AND k.supervisor_id = s.supervisor_id AND k.removed_at IS NULL)`;

/** The first meeting with this clinician, from last week on, for which no session is recorded: somebody can add it. */
export const UNRECORDED_MEETING = (clinician: string, today: string) => `(
  SELECT jsonb_build_object('day', k.day, 'supervisorId', k.supervisor_id) FROM calendar_meetings k
   WHERE k.clinician_id = ${clinician} AND k.removed_at IS NULL AND k.day >= ${today} - ${CALENDAR_DAYS.back} AND k.supervision_id IS NULL AND k.dismissed_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM supervisions o WHERE o.clinician_id = k.clinician_id AND o.scheduled_date = k.day)
   ORDER BY k.day, k.starts_at LIMIT 1)`;

/** The state of the sync for each calendar, for the tracker (section 7). `connected: false` = no calendar is read at all. */
export async function calendarSyncStatus(): Promise<{ connected: boolean; calendars: any[] }> {
  const { rows } = await query(
    `SELECT y.supervisor_id AS "supervisorId", u.full_name AS "supervisorName", y.status, y.last_attempt_at AS "lastAttemptAt",
            y.last_success_at AS "lastSuccessAt", y.failed_since AS "failedSince", y.last_error AS error
       FROM supervisor_calendar_sync y JOIN users u ON u.id = y.supervisor_id ORDER BY lower(u.full_name)`);
  return { connected: calendarDriver() !== "off", calendars: rows };
}
