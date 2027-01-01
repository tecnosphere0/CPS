/**
 * config/training.ts: labels and role gates of training and supervision (Module 07 section 4). The API refuses the
 * same things; hiding them here is only so that nobody sees a button that does not work for them.
 */
import { fmtDate } from "../lib/formatters";

const MANAGERS = ["super_admin", "compliance_training"];
const CONTENT = [...MANAGERS, "director"];
const MISSED_LOG = [...CONTENT, "ops_manager"];
const STATUS = [...MISSED_LOG, "workforce"];

/** The screens of section 7 and who gets them. An ops_manager sees their own staff on them. Finance has none. */
export const TRAINING_PAGES = {
  tracker:      { path: "/dashboard/supervision", roles: STATUS },
  missedLog:    { path: "/dashboard/supervision-cancellations", roles: MISSED_LOG },
  remote:       { path: "/dashboard/remote-supervision", roles: MISSED_LOG },
  competencies: { path: "/dashboard/competency", roles: CONTENT },
  cppe:         { path: "/dashboard/cppe", roles: STATUS },
  resources:    { path: "/dashboard/resources", roles: STATUS },
  mhra:         { path: "/dashboard/mhra", roles: CONTENT },
  /** One session with its form, documents and competencies: these can hold clinical cases (TRN 12). */
  session:      { path: "/dashboard/clinicians/:clinicianId/supervision/:sessionId", roles: CONTENT },
};
export const sessionPath = (clinicianId: string, sessionId: string) => `/dashboard/clinicians/${clinicianId}/supervision/${sessionId}`;
export const supervisionTab = (clinicianId: string) => `/dashboard/clinicians/${clinicianId}?tab=supervision-log`;

export const REFLECTION_TYPES = ["remote", "reflection_incident"];

export const SESSION_TYPES: [string, string][] = [
  ["monthly", "Monthly"],
  ["remote", "Remote"],
  ["reflection_incident", "Reflection (incident)"],
];
export const SESSION_STATUSES: [string, string][] = [
  ["booked", "Booked"],
  ["attended", "Attended"],
  ["missed", "Missed"],
  ["cancelled", "Cancelled"],
];
export const RAG_COLOURS: [string, string][] = [["green", "Green"], ["amber", "Amber"], ["red", "Red"]];

/**
 * A month without a session was not a session: it can stay missed or be cancelled with a reason, and nothing else. One
 * that is still to come cannot be attended or missed yet. `today` is the day in the UK.
 */
export const statusesFor = (session: { emptyMonth?: string | null; scheduledDate?: string | null } | null | undefined, today: string) =>
  SESSION_STATUSES.filter(([key]) => (session?.emptyMonth ? ["missed", "cancelled"] : session?.scheduledDate && session.scheduledDate > today ? ["booked", "cancelled"] : ["booked", "attended", "missed", "cancelled"]).includes(key));

const REFLECTION_LABELS: Record<string, string> = {
  pending: "Reflection to be written", in_progress: "Reflection in draft", completed: "Reflection submitted", overdue: "Reflection overdue",
};
const labelIn = (list: [string, string][], value?: string | null) => list.find(([key]) => key === value)?.[1];

export const sessionTypeLabel = (type?: string | null) => labelIn(SESSION_TYPES, type) ?? "Type not recorded";
/** An entry of the earlier log has no status: attendance was not recorded then. */
export const sessionStatusLabel = (status?: string | null) => labelIn(SESSION_STATUSES, status) ?? "Older entry, attendance not recorded";
/** A clinician without a colour this month, when the log from before the tracker has entries of them. */
export const olderEntriesText = ({ count, last }: { count: number; last: string | null }) =>
  `${count} older ${count === 1 ? "entry" : "entries"} from before the tracker, without a status${last ? `. The last is of ${fmtDate(last)}` : ""}`;
/** A session the sync booked. It is for a person to say whether it was held. */
export const FROM_CALENDAR = "Booked from the supervisor's calendar";
/** The day of a session, or the month in which there was none ("2026-11" is "November 2026"). */
export const sessionTitle = (session: { emptyMonth?: string | null; scheduledDate?: string | null }) =>
  session.emptyMonth
    ? new Date(`${session.emptyMonth}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" })
    : fmtDate(session.scheduledDate);
export const reflectionLabel = (status?: string | null) => (status ? REFLECTION_LABELS[status] ?? null : null);

/** A booked session went by, was not cancelled, and is green for that reason only (section 10 pt3). */
export const NOT_CONFIRMED = "Not confirmed by a person";

/** What the supervisor's calendar says about a session. It can book one, and never says that it was held (TRN 02). */
export function calendarNote({ calendarStatus, calendarDay, calendarFailed }: { calendarStatus?: string | null; calendarDay?: string | null; calendarFailed?: boolean }): string | null {
  if (calendarFailed) return "The supervisor's calendar cannot be read";
  if (calendarStatus === "moved") return `Moved to ${fmtDate(calendarDay)} in the calendar`;
  if (calendarStatus === "removed") return "Cancelled in the calendar";
  if (calendarStatus === "not_found") return "Not in the calendar";
  return calendarStatus === "in_calendar" ? "In the calendar" : null;
}
/** The calendar gives a reason to look at this session. */
export const calendarContradicts = (session?: { calendarStatus?: string | null } | null) => ["moved", "removed"].includes(session?.calendarStatus ?? "");

export const COMPETENCY_STATUSES: [string, string][] = [
  ["not_yet", "Not yet"], ["achieved_this_session", "Achieved this session"], ["reviewed_previously", "Reviewed previously"],
];
export const competencyLabel = (status?: string | null) => labelIn(COMPETENCY_STATUSES, status) ?? "—";

export const CPPE_STATUSES: [string, string][] = [
  ["enrolled", "Enrolled"], ["completed", "Completed"], ["exempt", "Exempt"], ["not_enrolled", "Not enrolled"], ["to_check", "To check"],
];
export const CPPE_PROGRESS: [string, string][] = [["on_track", "On track"], ["behind", "Behind"], ["not_known", "Not known"]];
export const cppeStatusLabel = (status?: string | null) => labelIn(CPPE_STATUSES, status) ?? "—";
export const cppeProgressLabel = (progress?: string | null) => labelIn(CPPE_PROGRESS, progress) ?? "—";

/** The CPPE days in words. Days that are not known are said to be so, and never shown as 0. */
export function cppeDays({ daysKnown, daysUsed, daysLeft, daysBooked, partDays, maxDays }: any): string {
  if (!daysKnown) return "Not known";
  return [`${daysUsed} used, ${daysLeft} left of ${maxDays}`, daysBooked && `${daysBooked} booked`, partDays && `${partDays} part ${partDays === 1 ? "day" : "days"} not counted`]
    .filter(Boolean).join(" · ");
}
/** What needs attention in a CPPE record. */
export const cppeFlags = (record: any): string[] => [
  record.status === "to_check" && "Exempt and enrolled or completed at once",
  record.status === "enrolled" && !record.startDate && "No start date",
  record.overLimit === true && `More than ${record.maxDays} days`,
  record.courseEnded && "Course time is over",
  record.noDatesSince && "No CPPE date for more than a month",
  record.daysBeforeMissing && "Days used before they were counted here are not entered",
].filter(Boolean) as string[];

/** What a role may do with supervision and CPPE. */
export function trainingAccess(role: string | undefined) {
  const r = String(role || "").toLowerCase();
  const manage = ["super_admin", "compliance_training", "training"].includes(r);
  return {
    manage,
    changeRag: manage || r === "workforce" || r === "workforce_manager",
    /** Notes, action items, reflections, documents and CPPE notes. */
    readContent: manage || r === "director" || r === "clinician",
    remove: r === "super_admin",
  };
}

/** Why a request was refused: the first field that is wrong, or the message of the server. */
export const refusalText = (err: any, fallback: string): string =>
  err?.response?.data?.errors?.[0]?.message || err?.response?.data?.message || fallback;
