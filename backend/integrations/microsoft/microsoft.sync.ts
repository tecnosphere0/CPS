/**
 * integrations/microsoft/microsoft.sync.ts: reads the supervisors' calendars and keeps their meetings with clinicians
 * (TRN 02). The bookings that follow from them are made in lib/calendarBookings.ts, in the same transaction.
 *
 * PROVISIONAL, because the documents do not say how a supervision meeting is told from another one: a meeting is kept
 * when a current clinician is in it and everybody else in it is a CPS user or a clinician. With anyone else in it, it is
 * taken to be a client meeting, which this module must not import (section 10 pt4, pt22), unless it is known to be a
 * supervision: a session is booked for that clinician that day, or an earlier sync saw the meeting, or its series, with
 * one. So a guest who is added to a supervision does not make it disappear. No subject is read or kept.
 */
import { inTransaction, query } from "../../config/db.js";
import Clinician from "../../models/Clinician.js";
import User from "../../models/User.js";
import { isCurrentClinician, ukDay } from "../../lib/clinicianCompliance.js";
import { ensureClinicianRow } from "../../lib/syncClinicianStub.js";
import { isUuid } from "../../lib/tableStore.js";
import { bookFromCalendar, type CalendarChange } from "../../lib/calendarBookings.js";
import { auditSession } from "../../lib/supervisions.js";
import { CalendarClient, CalendarError, CalendarMeeting, calendarClient } from "./microsoft.client.js";
import { CALENDARS_AT_A_TIME, CALENDAR_DAYS, calendarMailboxes } from "./microsoft.config.js";

const DAY_MS = 86_400_000;
const address = (email: any): string => String(email ?? "").trim().toLowerCase();
const idOf = (value: any): string => String(value?._id ?? value ?? "");

interface KeptMeeting { event_id: string; clinician_id: string; series_id: string | null; starts_at: string; ends_at: string; day: string }

/** Who an address belongs to. An address of two clinicians belongs to neither: it is not guessed. */
async function addressBook(today: string) {
  const [everyone, users] = await Promise.all([(Clinician as any).find({}).lean(), (User as any).find({ isActive: true }).lean()]);
  const emailOf = new Map<string, string>(users.map((u: any) => [idOf(u), address(u.email)]));
  const clinicians = new Map<string, Set<string>>();
  for (const c of everyone.filter((c: any) => isUuid(c._id) && isCurrentClinician(c, today))) {
    for (const email of [address(c.email), emailOf.get(idOf(c.user)) ?? ""].filter(Boolean)) clinicians.set(email, (clinicians.get(email) ?? new Set()).add(c._id));
  }
  const staff = new Map<string, string>(users.filter((u: any) => u.role !== "clinician" && u.email).map((u: any) => [address(u.email), idOf(u)]));
  return { clinicians, staff };
}
type AddressBook = Awaited<ReturnType<typeof addressBook>>;

/** What is known to be a supervision of this supervisor: "clinician|day", "clinician|event" and "clinician|series". */
async function knownSupervisions(supervisorId: string): Promise<Set<string>> {
  const { rows } = await query(
    `SELECT clinician_id || '|' || scheduled_date AS key FROM supervisions WHERE supervisor_id = $1 AND status = 'booked'
     UNION SELECT clinician_id || '|' || unnest(ARRAY[event_id, series_id]) FROM calendar_meetings WHERE supervisor_id = $1 AND supervision_id IS NOT NULL`, [supervisorId]);
  return new Set(rows.map((r: any) => r.key));
}

/** The meetings of one calendar that are supervision meetings, one for each clinician in them. */
export function supervisionMeetings(meetings: CalendarMeeting[], book: AddressBook, known: Set<string> = new Set()): KeptMeeting[] {
  const all = meetings.filter((m) => !m.cancelled).flatMap((m) => {
    const clinicians = new Set(m.people.map((p) => book.clinicians.get(p)).filter((ids) => ids?.size === 1).map((ids) => [...ids!][0]));
    const guests = !m.people.every((p) => book.staff.has(p) || book.clinicians.has(p));
    return [...clinicians].map((clinician_id) => ({
      guests, event_id: m.eventId, clinician_id, series_id: m.seriesId, starts_at: m.startsAt, ends_at: m.endsAt, day: ukDay(Date.parse(m.startsAt)),
    }));
  });
  const internal = new Set(all.filter((m) => !m.guests).map((m) => `${m.clinician_id}|${m.day}`));
  return all.filter((m) => {
    const is = (key: string | null) => key !== null && known.has(`${m.clinician_id}|${key}`);
    // A client meeting on the day of a supervision is no supervision when the supervision itself is in the calendar too.
    return !m.guests || is(m.event_id) || is(m.series_id) || (is(m.day) && !internal.has(`${m.clinician_id}|${m.day}`));
  }).map(({ guests, ...m }) => m);
}

/** Stores one calendar as it is now, with the bookings that follow from it and "the sync worked", or nothing at all. */
async function keep(supervisorId: string, meetings: KeptMeeting[], from: string, to: string, at: Date): Promise<CalendarChange[]> {
  for (const id of new Set(meetings.map((m) => m.clinician_id))) await ensureClinicianRow(id);
  return inTransaction(async () => {
    // Two syncs of one calendar take turns, so that a meeting is booked once.
    await query("SELECT pg_advisory_xact_lock(hashtext('training-calendar'), hashtext($1))", [supervisorId]);
    await query(
      `WITH seen AS (
         SELECT * FROM jsonb_to_recordset($2::jsonb) AS m(event_id text, clinician_id uuid, series_id text, starts_at timestamptz, ends_at timestamptz, day date)
       ), kept AS (
         INSERT INTO calendar_meetings (supervisor_id, event_id, clinician_id, series_id, starts_at, ends_at, day)
         SELECT $1, event_id, clinician_id, series_id, starts_at, ends_at, day FROM seen
         ON CONFLICT (supervisor_id, event_id, clinician_id) DO UPDATE
            SET series_id = EXCLUDED.series_id, starts_at = EXCLUDED.starts_at, ends_at = EXCLUDED.ends_at, day = EXCLUDED.day, removed_at = NULL
       ), gone AS (
         UPDATE calendar_meetings m SET removed_at = $5
          WHERE m.supervisor_id = $1 AND m.removed_at IS NULL AND m.ends_at > $3 AND m.starts_at < $4
            AND NOT EXISTS (SELECT 1 FROM seen WHERE seen.event_id = m.event_id AND seen.clinician_id = m.clinician_id)
       )
       INSERT INTO supervisor_calendar_sync (supervisor_id, status, last_attempt_at, last_success_at) VALUES ($1, 'ok', $5, $5)
       ON CONFLICT (supervisor_id) DO UPDATE SET status = 'ok', last_attempt_at = $5, last_success_at = $5, last_error = NULL, failed_since = NULL`,
      [supervisorId, JSON.stringify(meetings), from, to, at]);
    return bookFromCalendar(supervisorId, ukDay(at.getTime()));
  });
}

const ACTIONS: Record<CalendarChange["action"], [string, (c: CalendarChange) => string]> = {
  booked:       ["BOOK_SUPERVISION_FROM_CALENDAR",   ({ after }) => `System: booked for ${after.scheduled_date} from the supervisor's calendar`],
  moved:        ["MOVE_SUPERVISION_FROM_CALENDAR",   ({ before, after }) => `System: moved from ${before.scheduled_date} to ${after.scheduled_date} with the supervisor's calendar`],
  cancelled:    ["CANCEL_SUPERVISION_FROM_CALENDAR", ({ after }) => `System: the meeting of ${after.scheduled_date} was cancelled in the supervisor's calendar`],
  booked_again: ["BOOK_SUPERVISION_FROM_CALENDAR",   ({ after }) => `System: booked again for ${after.scheduled_date}, because the meeting is back in the supervisor's calendar`],
};

/** The meetings stay as they were last read, so the last known status is kept (agreed position). */
const failed = (supervisorId: string, message: string, at: Date) => query(
  `INSERT INTO supervisor_calendar_sync AS y (supervisor_id, status, last_attempt_at, last_error, failed_since) VALUES ($1, 'failed', $2, $3, $2)
   ON CONFLICT (supervisor_id) DO UPDATE SET status = 'failed', last_attempt_at = $2, last_error = $3, failed_since = COALESCE(y.failed_since, $2)`,
  [supervisorId, at, message]);

export interface SyncResult {
  /** false: there is no connection to Microsoft, so nothing was read. */
  connected: boolean;
  read: number;
  failed: number;
  /** Mailboxes on the list that are not of an active CPS user. */
  unknown: number;
  /** Sessions the meetings booked, moved and cancelled. */
  booked: number;
  moved: number;
  cancelled: number;
}

/** Reads every calendar on the list. One that cannot be read does not stop the others. */
export async function syncCalendars(now: number = Date.now(), client: CalendarClient | null = calendarClient(), req: any = null): Promise<SyncResult> {
  const result: SyncResult = { connected: client !== null, read: 0, failed: 0, unknown: 0, booked: 0, moved: 0, cancelled: 0 };
  if (!client) return result;
  const book = await addressBook(ukDay(now));
  const mailboxes = calendarMailboxes();
  const waiting = mailboxes.filter((m) => book.staff.has(m));
  result.unknown = mailboxes.length - waiting.length;
  // A calendar that is no longer on the list is not read any more, and what was read of it goes.
  const supervisors = waiting.map((m) => book.staff.get(m)!);
  for (const table of ["calendar_meetings", "supervisor_calendar_sync"]) await query(`DELETE FROM ${table} WHERE supervisor_id <> ALL($1::uuid[])`, [supervisors]);

  const [from, to] = [now - CALENDAR_DAYS.back * DAY_MS, now + CALENDAR_DAYS.ahead * DAY_MS].map((t) => new Date(t).toISOString());
  await Promise.all(Array.from({ length: CALENDARS_AT_A_TIME }, async () => {
    for (let mailbox = waiting.shift(); mailbox; mailbox = waiting.shift()) {
      const supervisorId = book.staff.get(mailbox)!;
      try {
        const meetings = supervisionMeetings(await client.meetings(mailbox, from, to), book, await knownSupervisions(supervisorId));
        const changes = await keep(supervisorId, meetings, from, to, new Date(now));
        result.read++;
        for (const change of changes) {
          result[change.action === "booked_again" ? "booked" : change.action]++;
          const [action, detail] = ACTIONS[change.action];
          await auditSession(req, action, detail(change), { before: change.before ?? undefined, after: change.after });
        }
      } catch (err: any) {
        const known = err instanceof CalendarError;
        console.error("[calendar] a calendar could not be read:", err.message);
        await failed(supervisorId, known ? err.message : "The calendar could not be stored", new Date(now));
        result.failed++;
      }
    }
  }));
  return result;
}
