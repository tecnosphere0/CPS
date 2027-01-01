/** Labels, dates and grouping for the gap and cover screens (ROT 07 to ROT 11). */
import type { CoverRequestRow, CoverWindow, GapClinicianFilters, GapWindow, RotaGap } from "../../../hooks/useRota";
import type { CoverTarget } from "./CoverBookingModal";

export const UNASSIGNED = "unassigned";

export const REASON_LABELS: Record<RotaGap["reason"], string> = {
  approved_leave: "Approved leave",
  sick: "Sick",
  vacancy: "Vacancy",
};

export const BAND_LABELS: Record<RotaGap["urgency_band"], string> = {
  red: "Within 14 days",
  amber: "15 to 28 days",
  yellow: "29 to 60 days",
  grey: "Over 60 days",
};

export const GAP_WINDOWS: Record<GapWindow, string> = {
  "14d": "Next 14 days",
  "28d": "Next 28 days",
  "2m": "Next 2 months",
  "3m": "Next 3 months",
  "6m": "Next 6 months",
};

export const COVER_WINDOWS: Record<CoverWindow, string> = {
  "1m": "Next 1 month",
  "6w": "Next 6 weeks",
  "2m": "Next 2 months",
  "3m": "Next 3 months",
};

export const REQUEST_STATUS_LABELS: Record<string, string> = { open: "Open", filled: "Filled", cancelled: "Cancelled" };

export const CLINICIAN_TYPES: Record<string, string> = {
  pharmacist: "Pharmacist",
  technician: "Pharmacy technician",
  ip: "Independent prescriber",
};

export const clinicianTypeLabel = (type: string | null | undefined): string =>
  CLINICIAN_TYPES[String(type ?? "").toLowerCase()] ?? (type || "Type not recorded");

/* ─── Dates, times and numbers ───────────────────────────────────────────── */

/** "2026-12-28" → "Mon 28 Dec 2026", on the day itself in every timezone. */
export const formatDay = (date: string): string =>
  new Date(`${date.slice(0, 10)}T00:00:00`)
    .toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" })
    .replace(",", "");

/** "2026-12" → "December 2026" */
export const formatMonth = (month: string): string =>
  new Date(`${month.slice(0, 7)}-01T00:00:00`).toLocaleDateString("en-GB", { month: "long", year: "numeric" });

/** A moment, such as when an email was sent, in UK time. */
export const formatMoment = (moment: string): string =>
  new Date(moment).toLocaleString("en-GB", {
    timeZone: "Europe/London", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
  });

export const formatTimes = (start: string | null, end: string | null): string =>
  start && end ? `${start.slice(0, 5)} to ${end.slice(0, 5)}` : "All day";

export const formatHours = (hours: number | null): string =>
  hours == null ? "Hours not set" : count(Math.round(Number(hours) * 100) / 100, "hour");

export const formatPercent = (percent: number): string => `${Math.round(percent * 10) / 10}%`;

export const count = (n: number, noun: string): string => `${n.toLocaleString("en-GB")} ${noun}${n === 1 ? "" : "s"}`;

/** Today in the UK, as YYYY-MM-DD. */
export const londonToday = (now: Date = new Date()): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);

/** The months around today, as YYYY-MM, the oldest first. */
export const monthsAround = (today: string, before: number, after: number): string[] => {
  const [year, month] = today.split("-").map(Number);
  return Array.from({ length: before + after + 1 }, (_, i) => {
    const index = year * 12 + (month - 1) - before + i;
    return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
  });
};

/** The period of the dashboard is a window ("6w") or a calendar month ("2026-12"). */
export const periodParams = (period: string): { window: CoverWindow } | { month: number; year: number } => {
  const month = /^(\d{4})-(\d{2})$/.exec(period);
  return month ? { month: Number(month[2]), year: Number(month[1]) } : { window: period as CoverWindow };
};

/* ─── Gaps and cover requests ────────────────────────────────────────────── */

const startOf = (row: { date: string; start_time: string | null }) => `${row.date.slice(0, 10)} ${row.start_time ?? "00:00"}`;
const byStart = (a: Parameters<typeof startOf>[0], b: Parameters<typeof startOf>[0]) => startOf(a).localeCompare(startOf(b));

/** The gaps under the month they are in. Months without a gap are left out. */
export const groupGapsByMonth = (gaps: RotaGap[], months: { month: string; total: number; hours: number }[]) =>
  months
    .map(({ month, total, hours }) => ({
      month: month.slice(0, 7), total, hours,
      gaps: gaps.filter((gap) => gap.date.startsWith(month.slice(0, 7))).sort(byStart),
    }))
    .filter((group) => group.gaps.length > 0);

/** Requests that are unfilled shortly before the shift come first, then the earliest shift. */
export const alertsFirst = (requests: CoverRequestRow[]): CoverRequestRow[] =>
  [...requests].sort((a, b) => Number(b.unfilled_alert) - Number(a.unfilled_alert) || byStart(a, b));

export const targetOfGap = (gap: RotaGap): CoverTarget => ({
  id: gap.id, practice_id: gap.practice_id, practice_name: gap.practice_name, date: gap.date,
  start_time: gap.start_time, end_time: gap.end_time, hours: gap.hours, clinical_system: gap.clinical_system,
  experience_options: gap.cover_request?.experience_options ?? [],
});

export const targetOfRequest = (request: CoverRequestRow): CoverTarget => ({
  id: request.shift_id || request.gap_id, practice_id: request.practice_id, practice_name: request.practice_name, date: request.date,
  start_time: request.start_time, end_time: request.end_time, hours: request.hours_needed, clinical_system: request.clinical_system,
  experience_options: request.experience_options,
});

/** What can be changed about a gap: its shift, or the cover request of one that was raised by hand. */
export interface GapToChange { shift_id: string | null; request_id: string | null; practice_name: string | null; date: string; start_time: string | null; end_time: string | null }

/** Null for the slot of a base pattern without a shift: that follows from the pattern and from leave. */
export function gapToChange(gap: RotaGap | CoverRequestRow): GapToChange | null {
  const { shift_id, practice_name, date, start_time, end_time } = gap;
  const request_id = "cover_request" in gap ? gap.cover_request?.id ?? null : gap.id;
  if (!gap.can_edit || !(shift_id || (gap.base_pattern_id === null && request_id))) return null;
  return { shift_id, request_id, practice_name, date, start_time, end_time };
}

/** The list of a select with the chosen one in it, also when this period has nothing for them. */
export const withChosen = <T extends { id: string; name: string }>(list: T[], id: string, name = "Chosen ops manager") =>
  !id || id === UNASSIGNED || list.some((item) => item.id === id) ? list : [...list, { id, name }];

/** Null when both times are filled in the right order, or both are empty (the whole day). */
export const timesProblem = (start: string, end: string): string | null =>
  !start && !end ? null : !start || !end ? "Fill in both times, or neither." : end <= start ? "The end time must be after the start time." : null;

/** Only the filters that are filled in are sent. */
export const clinicianFilters = ({ available_only, ...filters }: GapClinicianFilters): GapClinicianFilters => ({
  available_only,
  ...Object.fromEntries(Object.entries(filters).map(([key, value]) => [key, value?.trim()]).filter(([, value]) => value)),
});

export const serverMessage = (error: any, otherwise: string): string => error?.response?.data?.message || otherwise;
