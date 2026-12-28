/**
 * config/training.ts: labels and role gates of training and supervision (Module 07 section 4). The API refuses the
 * same things; hiding them here is only so that nobody sees a button that does not work for them.
 */
import { fmtDate } from "../lib/formatters";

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

/** A month without a session was not a session: it can stay missed or be cancelled with a reason, and nothing else. */
export const statusesFor = (session?: { emptyMonth?: string | null } | null) =>
  session?.emptyMonth ? SESSION_STATUSES.filter(([key]) => key === "missed" || key === "cancelled") : SESSION_STATUSES;

const REFLECTION_LABELS: Record<string, string> = {
  pending: "Reflection to be written", in_progress: "Reflection in draft", completed: "Reflection submitted", overdue: "Reflection overdue",
};
const labelIn = (list: [string, string][], value?: string | null) => list.find(([key]) => key === value)?.[1];

export const sessionTypeLabel = (type?: string | null) => labelIn(SESSION_TYPES, type) ?? "Type not recorded";
/** An entry of the earlier log has no status: attendance was not recorded then. */
export const sessionStatusLabel = (status?: string | null) => labelIn(SESSION_STATUSES, status) ?? "Older entry";
/** The day of a session, or the month in which there was none ("2026-11" is "November 2026"). */
export const sessionTitle = (session: { emptyMonth?: string | null; scheduledDate?: string | null }) =>
  session.emptyMonth
    ? new Date(`${session.emptyMonth}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" })
    : fmtDate(session.scheduledDate);
export const reflectionLabel = (status?: string | null) => (status ? REFLECTION_LABELS[status] ?? null : null);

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
