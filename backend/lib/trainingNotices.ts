/**
 * lib/trainingNotices.ts: the emails of training and supervision: reminders to a clinician and the alerts of TRN 14.
 * Module 12 adds the in-app part.
 *
 * Each notice is found from the records as they are now, and `training_notices_sent` says what already went to whom.
 * So a second run on the same day sends nothing, and what a day without a run or a failing mail server left out goes
 * with the next run. Somebody gets one email for each kind of notice, with a line for each record it is about. An email
 * has no reasons, notes or clinical content in it.
 *
 * A clinician gets nothing before their first day, once they have left, or while they are away. Only Module 08 knows who
 * is away; until it is built nobody is taken to be (`leaveChecked: false`).
 */
import { query } from "../config/db.js";
import { FRAMEWORK_DAYS, MHRA_DAYS, MISSED_NOTICE_DAYS, REFLECTION_DAYS, REFLECTION_REMINDER_DAYS, RESOURCE_NOTICE_DAYS } from "../config/trainingConfig.js";
import Clinician from "../models/Clinician.js";
import User from "../models/User.js";
import { sendTrainingNoticeEmail } from "../utils/sendEmail.js";
import { isCurrentClinician, ukDay } from "./clinicianCompliance.js";
import { complianceRole } from "./complianceAccess.js";
import { newCount, sender, type SendCount } from "./complianceReminders.js";
import { clinicianEmail } from "./complianceReview.js";
import { cppeRecords } from "./cppe.js";
import { longDate } from "./emailTemplates.js";
import { leaveModule } from "./leaveModule.js";
import { DAY, REFLECTION_OPEN, STANDS } from "./supervisions.js";
import { isUuid } from "./tableStore.js";

interface Recipient { id: string; name: string; email: string }
/** One line of an email. `to` is empty when there is nobody with an address. */
interface Notice { subjectId: string; dueOn: string; line: string; to: Recipient[] }

const DAY_MS = 86_400_000;
const addDays = (day: string, days: number): string => new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10);
const idOf = (value: any): string => String(value?._id ?? value ?? "");
const UK_DATE = (time: string) => `(${time} AT TIME ZONE 'Europe/London')::date`;
const SESSION: Record<string, string> = { monthly: "supervision", remote: "remote supervision", reflection_incident: "reflection on an incident" };

const session = (r: any) => `${SESSION[r.type] ?? SESSION.monthly}${r.date ? ` of ${longDate(r.date)}` : ""}`;

/** Who is who on this day. */
async function peopleOn(today: string) {
  const [everyone, users] = await Promise.all([(Clinician as any).find({}).lean(), (User as any).find({ isActive: true }).lean()]);
  const current: any[] = everyone.filter((c: any) => isUuid(c._id) && isCurrentClinician(c, today));
  const started = current.filter((c) => (c.startDate ? String(c.startDate).slice(0, 10) <= today : c.status !== "onboarding"));
  const away = await leaveModule.absentThroughout(started.map((c) => c._id), today, today);

  const named = new Map(current.map((c) => [c._id, c]));
  const working = new Set(started.map((c) => c._id));
  const staff = (role: string): Recipient[] =>
    users.filter((u: any) => complianceRole(u) === role && u.email).map((u: any) => ({ id: u._id, name: u.fullName, email: u.email }));
  const [compliance, directors, leads] = ["compliance_training", "director", "ops_manager"].map(staff);
  return {
    /** Active or onboarding, also before the first day. */
    current: named,
    /** The same, from the first day on. */
    working: (id: string) => (working.has(id) ? named.get(id) : undefined),
    present: started.filter((c) => !away?.includes(c._id)),
    leaveChecked: away !== null,
    compliance, directors,
    lead: (clinician: any) => leads.filter((u) => u.id === idOf(clinician.opsLead)),
    async self(clinician: any): Promise<Recipient[]> {
      const email = await clinicianEmail(clinician);
      return email ? [{ id: isUuid(idOf(clinician.user)) ? idOf(clinician.user) : clinician._id, name: clinician.fullName, email }] : [];
    },
  };
}
type People = Awaited<ReturnType<typeof peopleOn>>;
type Finder = (today: string, people: People) => Promise<Notice[]>;

/** The rows about a clinician who has started, with their clinician. */
const about = (rows: any[], people: People) =>
  rows.map((r) => ({ ...r, clinician: people.working(r.clinician_id) })).filter((r) => r.clinician);
/** Notices to the clinicians themselves, for those who are not away. */
async function toThemselves(rows: any[], people: People, notice: (row: any) => Omit<Notice, "to">): Promise<Notice[]> {
  const present = new Map(people.present.map((c) => [c._id, c]));
  return Promise.all(rows.filter((r) => present.has(r.clinician_id)).map(async (r) => ({ ...notice(r), to: await people.self(present.get(r.clinician_id)) })));
}

/** TRN 14: a missed session, and a month that ended without one (TRN 01). */
const supervisionMissed: Finder = async (today, people) => {
  const { rows } = await query(
    `SELECT s.id, s.clinician_id, s.type, s.scheduled_date::text AS date, to_char(s.empty_month, 'FMMonth YYYY') AS month, ${UK_DATE("m.created_at")}::text AS due
       FROM supervisions s JOIN supervision_missed_log m ON m.supervision_id = s.id
       LEFT JOIN app_records a ON a.model = 'Clinician' AND a.id = s.clinician_id::text
      WHERE s.status = 'missed' AND ${STANDS} AND ${DAY} BETWEEN $1::date - ${MISSED_NOTICE_DAYS} AND $1::date
      ORDER BY ${DAY}, lower(a.data->>'fullName'), s.id`, [today]);
  return about(rows, people).map((r) => ({
    subjectId: r.id, dueOn: r.due, to: [...people.compliance, ...people.lead(r.clinician), ...people.directors],
    line: `${r.clinician.fullName}: ${r.month ? `no supervision in ${r.month}` : session(r)}`,
  }));
};

const openReflections = async (today: string, days: number): Promise<any[]> =>
  (await query(
    `SELECT s.id, s.clinician_id, s.type, s.scheduled_date::text AS date, s.reflection_shared_on::text AS shared, $1::date - s.reflection_shared_on AS days
       FROM supervisions s WHERE ${REFLECTION_OPEN("$1::date", days)} ORDER BY s.reflection_shared_on, s.id`, [today])).rows;

/** TRN 05: on day 3 and day 6, and every day from day 7. The last of these days that was reached counts, so none is lost. */
const reflectionReminder: Finder = async (today, people) =>
  toThemselves(await openReflections(today, REFLECTION_REMINDER_DAYS[0]), people, (r) => {
    const overdue = r.days >= REFLECTION_DAYS;
    const point = overdue ? r.days : Math.max(...REFLECTION_REMINDER_DAYS.filter((d) => d <= r.days));
    return { subjectId: r.id, dueOn: addDays(r.shared, point), line: `Your ${session(r)}: ${overdue ? "overdue since" : "due by"} ${longDate(addDays(r.shared, REFLECTION_DAYS))}` };
  });

/** TRN 05, TRN 14: once, on day 7. */
const reflectionOverdue: Finder = async (today, people) =>
  about(await openReflections(today, REFLECTION_DAYS), people).map((r) => ({
    subjectId: r.id, dueOn: addDays(r.shared, REFLECTION_DAYS), to: [...people.compliance, ...people.lead(r.clinician)],
    line: `${r.clinician.fullName}: ${session(r)}, shared on ${longDate(r.shared)}`,
  }));

const unacknowledged = async (today: string, which: string): Promise<any[]> =>
  (await query(
    `SELECT k.alert_id AS id, k.clinician_id, t.title, t.alert_date::text AS date, ${UK_DATE("k.circulated_at")}::text AS sent,
            (SELECT count(*)::int FROM mhra_acknowledgements n WHERE n.alert_id = t.id) AS sent_to
       FROM mhra_acknowledgements k JOIN mhra_alerts t ON t.id = k.alert_id
      WHERE k.acknowledged_at IS NULL AND ${UK_DATE("k.circulated_at")} ${which} $1::date - ${MHRA_DAYS} ORDER BY t.alert_date, t.id`, [today])).rows;
const alertLine = (r: any) => `${r.title} (${longDate(r.date)})`;

/** TRN 06: the alert itself. From day 7 the daily reminder takes its place. */
const mhraAlert: Finder = async (today, people) =>
  toThemselves(await unacknowledged(today, ">"), people, (r) => ({ subjectId: r.id, dueOn: r.sent, line: alertLine(r) }));
/** TRN 06: every day from day 7 until it is acknowledged. */
const mhraReminder: Finder = async (today, people) =>
  toThemselves(await unacknowledged(today, "<="), people, (r) => ({ subjectId: r.id, dueOn: today, line: alertLine(r) }));
/** TRN 06, TRN 14: once for each alert, with the names. */
const mhraNotAcknowledged: Finder = async (today, people) => {
  const byAlert = new Map<string, any[]>();
  for (const r of about(await unacknowledged(today, "<="), people)) byAlert.set(r.id, [...(byAlert.get(r.id) ?? []), r]);
  return [...byAlert].map(([id, rows]) => ({
    subjectId: id, dueOn: addDays(rows[0].sent, MHRA_DAYS), to: people.compliance,
    line: `${alertLine(rows[0])}: ${rows.length} of ${rows[0].sent_to} have not acknowledged it: ${rows.map((r) => r.clinician.fullName).sort().join(", ")}`,
  }));
};

/** TRN 07, TRN 14: to every clinician. Replacing the file of a resource is not a new resource. */
const newResource: Finder = async (today, people) => {
  const { rows } = await query(
    `SELECT r.id, r.title, r.category, ${UK_DATE("r.created_at")}::text AS added FROM resources r
      WHERE ${UK_DATE("r.created_at")} > $1::date - ${RESOURCE_NOTICE_DAYS} ORDER BY r.created_at, r.id`, [today]);
  if (!rows.length) return [];
  const everyone = await Promise.all(people.present.map((c) => people.self(c)));
  return rows.flatMap((r: any) => everyone.map((to) => ({ subjectId: r.id, dueOn: r.added, line: `${r.title} (${r.category})`, to })));
};

/** TRN 04, TRN 14. A new starter may not have had their first day yet, and this goes to Compliance and Training. */
const frameworkNotSubmitted: Finder = async (today, people) => {
  const { rows } = await query(
    `SELECT id, clinician_id, requested_on::text AS requested FROM competency_framework_requests
      WHERE submitted_at IS NULL AND requested_on <= $1::date - ${FRAMEWORK_DAYS} ORDER BY requested_on, id`, [today]);
  return rows.filter((r: any) => people.current.has(r.clinician_id)).map((r: any) => ({
    subjectId: r.id, dueOn: addDays(r.requested, FRAMEWORK_DAYS), to: people.compliance,
    line: `${people.current.get(r.clinician_id).fullName}: requested on ${longDate(r.requested)}`,
  }));
};

/**
 * TRN 10, TRN 14: behind, no CPPE date for more than a month, and the end of the 18 months. The first two need the days
 * of Module 08, so until it is built nothing is sent about them. PROVISIONAL: TRN 14 does not name the third.
 */
const cppe = (since: (r: any) => string | null, text: (r: any) => string): Finder => async (today, people) => {
  const records = await cppeRecords([...people.current.values()].filter((c) => people.working(c._id)), today);
  return records.filter(since).map((r) => ({ subjectId: r.clinicianId, dueOn: since(r)!, line: `${r.clinicianName}: ${text(r)}`, to: people.compliance }));
};

const TO_STAFF = "/dashboard/clinicians?tab=supervision-log";
const TO_CPPE = "/dashboard/clinicians?tab=cppe-status";
const TO_PORTAL = "/portal/clinician";
interface Kind { find: Finder; subject: string; intro: string; note?: string; path: string }
const KINDS = {
  supervision_missed: {
    find: supervisionMissed, subject: "Supervision missed", intro: "These supervision sessions were missed, or a month ended without one:", path: TO_STAFF,
  },
  reflection_reminder: {
    find: reflectionReminder, subject: "Your reflection is waiting", intro: "Please complete and submit your reflection:", path: `${TO_PORTAL}/remote-supervision`,
  },
  reflection_overdue: {
    find: reflectionOverdue, subject: "Reflection overdue", intro: `These reflections were not submitted within ${REFLECTION_DAYS} days:`,
    note: "Exclusion from the KPI should be considered.", path: TO_STAFF,
  },
  mhra_alert: { find: mhraAlert, subject: "New MHRA alert", intro: "Please read this MHRA alert and acknowledge it:", path: TO_PORTAL },
  mhra_reminder: {
    find: mhraReminder, subject: "MHRA alert not acknowledged yet", intro: "Please read and acknowledge. This reminder comes every day until you have:", path: TO_PORTAL,
  },
  mhra_not_acknowledged: {
    find: mhraNotAcknowledged, subject: `MHRA alert not acknowledged within ${MHRA_DAYS} days`, intro: "Not every clinician has acknowledged:", path: "/dashboard/clinicians",
  },
  new_resource: { find: newResource, subject: "New in the resources library", intro: "This was added to the resources library:", path: TO_PORTAL },
  framework_not_submitted: {
    find: frameworkNotSubmitted, subject: "Competency framework not submitted", intro: `These new starters have not submitted their framework within ${FRAMEWORK_DAYS} days:`, path: "/dashboard/clinicians",
  },
  cppe_behind: {
    find: cppe((r) => r.behindSince, (r) => `${r.daysUsed} days used, ${r.daysExpected} expected by now`),
    subject: "CPPE behind", intro: "These clinicians have used fewer CPPE days than expected by now:", path: TO_CPPE,
  },
  cppe_no_dates: {
    find: cppe((r) => r.noDatesSince, (r) => `${r.daysLeft} days left, course ends on ${longDate(r.courseEndsOn)}`),
    subject: "No CPPE dates booked", intro: "These clinicians have had no CPPE date for more than a month and none is booked:", path: TO_CPPE,
  },
  cppe_course_over: {
    find: cppe((r) => (r.courseEnded ? r.courseEndsOn : null), (r) => `the ${r.courseMonths} months ended on ${longDate(r.courseEndsOn)}`),
    subject: "CPPE course time is over", intro: "The course time of these clinicians is over and CPPE is not marked completed:", path: TO_CPPE,
  },
} satisfies Record<string, Kind>;
export type TrainingEvent = keyof typeof KINDS;

/** Keeps what was not sent to this person yet, and records it as sent. */
async function claim(event: TrainingEvent, to: Recipient, notices: Notice[]): Promise<Notice[]> {
  const { rows } = await query(
    `INSERT INTO training_notices_sent (event, subject_id, recipient_id, due_on)
     SELECT $1, n.subject, $2, n.due FROM unnest($3::uuid[], $4::date[]) AS n(subject, due) ON CONFLICT DO NOTHING RETURNING subject_id, due_on::text AS due`,
    [event, to.id, notices.map((n) => n.subjectId), notices.map((n) => n.dueOn)]);
  const mine = new Set(rows.map((r: any) => `${r.subject_id}|${r.due}`));
  return notices.filter((n) => mine.has(`${n.subjectId}|${n.dueOn}`));
}
const release = (event: TrainingEvent, to: Recipient, notices: Notice[]) => query(
  `DELETE FROM training_notices_sent WHERE event = $1 AND recipient_id = $2 AND (subject_id, due_on) IN (SELECT * FROM unnest($3::uuid[], $4::date[]))`,
  [event, to.id, notices.map((n) => n.subjectId), notices.map((n) => n.dueOn)]);

/** So many emails at a time: an alert to a hundred clinicians is sent while the request that made it waits. */
const AT_A_TIME = 5;

/**
 * Sends the notices of these kinds that are due and were not sent yet. `left` counts the emails for which there was no
 * time within `limitMs`; they go with the next run.
 */
export async function sendTrainingNotices(
  now: number = Date.now(), events: TrainingEvent[] = Object.keys(KINDS) as TrainingEvent[], limitMs = Infinity,
): Promise<{ leaveChecked: boolean; sent: Partial<Record<TrainingEvent, SendCount & { left: number }>> }> {
  const started = performance.now();
  const today = ukDay(now);
  const people = await peopleOn(today);
  const failures = { inARow: 0 }; // one mail server for all of them
  const result: Partial<Record<TrainingEvent, SendCount & { left: number }>> = {};
  for (const event of events) {
    const { find, ...text } = KINDS[event] as Kind;
    const count = (result[event] = { ...newCount(), left: 0 });
    const byRecipient = new Map<string, { to: Recipient; notices: Notice[] }>();
    for (const notice of await find(today, people)) {
      if (!notice.to.length) count.noRecipient++;
      for (const to of notice.to) {
        if (!byRecipient.has(to.id)) byRecipient.set(to.id, { to, notices: [] });
        byRecipient.get(to.id)!.notices.push(notice);
      }
    }
    const sendOnce = sender(count, failures);
    const waiting = [...byRecipient.values()];
    await Promise.all(Array.from({ length: AT_A_TIME }, async () => {
      for (let next = waiting.shift(); next; next = waiting.shift()) {
        if (performance.now() - started > limitMs) { count.left++; continue; }
        const { to, notices } = next;
        let fresh: Notice[] = [];
        await sendOnce(
          async () => (fresh = await claim(event, to, notices)).length > 0,
          () => release(event, to, fresh),
          () => sendTrainingNoticeEmail({ ...text, event, name: to.name, email: to.email, lines: fresh.map((n) => n.line) }),
        );
      }
    }));
  }
  return { leaveChecked: people.leaveChecked, sent: result };
}

/** How long a request may take for its emails. */
const REQUEST_MS = 20_000;

/** For the request that made the record: its emails go at once. A failure does not undo the record; the daily job tries again. */
export async function sendAtOnce(event: "mhra_alert" | "new_resource"): Promise<(SendCount & { left: number }) | null> {
  try {
    return (await sendTrainingNotices(Date.now(), [event], REQUEST_MS)).sent[event]!;
  } catch (err: any) {
    console.error(`[training] the emails of ${event} could not be prepared:`, err.message);
    return null;
  }
}
