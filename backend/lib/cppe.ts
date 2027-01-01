/**
 * lib/cppe.ts: how far a clinician is with CPPE (TRN 09, TRN 10): the 28 days, the 18 months, and on track or behind.
 *
 * The days come from two places: `daysUsedBefore` on the record (from before Module 08 counts them) and the approved
 * CPPE days of Module 08. While Module 08 does not answer, the number of days is not known and is never shown as 0. Once it
 * does, a record without `daysUsedBefore` counts from 0, and `daysBeforeMissing` says so: otherwise nobody would ever get a
 * figure, because that field is empty until somebody fills it in.
 *
 * PROVISIONAL, open in section 10 pt23:
 *   - the days expected by now grow evenly over the course, in whole days: 28 days in 18 months is one in about 20 days;
 *   - a part day is not converted to a fraction of a day. Its number is shown, and a clinician whose status depends on
 *     how it counts is "not_known".
 */
import { query } from "../config/db.js";
import { leaveModule, type ApprovedCppeDay } from "./leaveModule.js";

const DAY_MS = 86_400_000;
const addDays = (day: string, days: number): string => new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10);

/** The same day of the month, `months` later, or the last day of a shorter month. */
export function addMonths(day: string, months: number): string {
  const [year, month, date] = day.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, month + months, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1 + months, Math.min(date, lastDay))).toISOString().slice(0, 10);
}

export const CPPE_STATUSES = ["enrolled", "exempt", "completed", "not_enrolled", "to_check"] as const;
export type CppeStatus = (typeof CPPE_STATUSES)[number];
export const CPPE_PROGRESS = ["on_track", "behind", "not_known"] as const;

/** One status from the three flags. `to_check`: an older record that is exempt and enrolled or completed at once. */
export function cppeStatusOf({ enrolled, exempt, completed }: any): CppeStatus {
  if (exempt) return enrolled || completed ? "to_check" : "exempt";
  return completed ? "completed" : enrolled ? "enrolled" : "not_enrolled";
}

export interface CppeProgress {
  status: CppeStatus;
  courseEndsOn: string | null;
  /** Whole months until the end; 0 in the last month and after it. null when no course is running. */
  monthsRemaining: number | null;
  courseEnded: boolean;
  /** false: the days are "not known", and the four numbers below are null. */
  daysKnown: boolean;
  daysUsed: number | null;
  daysBooked: number | null;
  /** What can still be booked: the maximum less the days used and the days booked. */
  daysLeft: number | null;
  /** The days count from 0 because nobody has entered those from before Module 08. */
  daysBeforeMissing: boolean;
  partDays: number | null;
  daysExpected: number | null;
  progress: (typeof CPPE_PROGRESS)[number] | null;
  /** More days approved than the maximum. null = not known. */
  overLimit: boolean | null;
  /** The day from which the clinician has been behind without a break, and the day after a month without any CPPE date. */
  behindSince: string | null;
  noDatesSince: string | null;
}

/** `record` has its limits filled in; `approved` is what Module 08 says of this clinician, null when that is not known. */
export function cppeProgress(record: any, approved: ApprovedCppeDay[] | null, today: string): CppeProgress {
  const status = cppeStatusOf(record);
  const { startDate: start, maxDays, courseMonths } = record;
  const endsOn = start ? addMonths(start, courseMonths) : null;
  const running = status === "enrolled" && !!start;
  const result: CppeProgress = {
    status, courseEndsOn: endsOn, monthsRemaining: null, courseEnded: running && endsOn! <= today, daysKnown: false,
    daysUsed: null, daysBooked: null, daysLeft: null, daysBeforeMissing: false, partDays: null, daysExpected: null, progress: null, overLimit: null,
    behindSince: null, noDatesSince: null,
  };

  const length = start ? (Date.parse(endsOn!) - Date.parse(start)) / DAY_MS : 0;
  const expectedOn = (day: string) => Math.floor((maxDays * Math.min(Math.max((Date.parse(day) - Date.parse(start)) / DAY_MS, 0), length)) / length);
  if (running) {
    let months = 0;
    while (addMonths(today, months + 1) <= endsOn!) months++;
    result.monthsRemaining = months;
    result.daysExpected = expectedOn(today);
    result.progress = "not_known";
  }
  if (approved === null) return result;
  const usedBefore = record.daysUsedBefore ?? 0;

  const days = [...approved].sort((a, b) => a.date.localeCompare(b.date));
  const full = days.filter((d) => d.hours === null).map((d) => d.date);
  const part = days.filter((d) => d.hours !== null).map((d) => d.date);
  const upTo = (list: string[], day: string) => list.filter((d) => d <= day).length;
  const used = usedBefore + upTo(full, today);
  const total = usedBefore + full.length;
  Object.assign(result, {
    daysKnown: true, daysUsed: used, daysBooked: total - used, daysLeft: Math.max(maxDays - total, 0), partDays: part.length,
    daysBeforeMissing: record.daysUsedBefore == null && (status === "enrolled" || status === "completed"),
    // A part day is more than nothing and less than a day.
    overLimit: total > maxDays ? true : part.length && total + part.length > maxDays ? null : false,
  });
  if (!running) return result;

  /** Behind for certain: also when each part day would count as a whole one. */
  const behindOn = (day: string) => usedBefore + upTo(full, day) + upTo(part, day) < expectedOn(day);
  result.progress = used >= result.daysExpected! ? "on_track" : behindOn(today) ? "behind" : "not_known";
  if (result.progress === "behind") {
    let since = today;
    while (behindOn(addDays(since, -1))) since = addDays(since, -1);
    result.behindSince = since;
  }
  // "No CPPE dates booked for more than a month": counted from the last date, or from the start when there is none.
  const noDates = addDays(addMonths(days.length && days[days.length - 1].date > start ? days[days.length - 1].date : start, 1), 1);
  if (!result.courseEnded && noDates <= today) result.noDatesSince = noDates;
  return result;
}

/** The limits for everybody (section 10 pt10). Until Module 14 has a screen for settings they are changed on the CPPE screen. */
export const cppeSettings = async (): Promise<{ maxDays: number; courseMonths: number; updatedAt: string }> =>
  (await query(`SELECT max_days AS "maxDays", course_months AS "courseMonths", updated_at AS "updatedAt" FROM cppe_settings`)).rows[0];

/** The CPPE records of these clinicians, with their limits, days and progress. */
export async function cppeRecords(clinicians: any[], today: string): Promise<any[]> {
  const [defaults, approved] = await Promise.all([
    cppeSettings(),
    leaveModule.approvedCppeDays(clinicians.map((c) => c._id)),
  ]);
  return clinicians.map((c) => {
    const record = {
      ...c.cppeStatus, clinicianId: c._id, clinicianName: c.fullName,
      maxDays: c.cppeStatus.maxDays ?? defaults.maxDays, courseMonths: c.cppeStatus.courseMonths ?? defaults.courseMonths,
    };
    return { ...record, ...cppeProgress(record, approved && approved.filter((day) => day.clinicianId === c._id), today) };
  });
}
/** The figures over all of them (TRN 10). A clinician is in one status; the rest is about those who are enrolled. */
export function cppeSummary(records: Array<CppeProgress & { startDate: string | null }>) {
  const count = (test: (r: CppeProgress & { startDate: string | null }) => boolean) => records.filter(test).length;
  return {
    clinicians: records.length,
    enrolled: count((r) => r.status === "enrolled"), exempt: count((r) => r.status === "exempt"), completed: count((r) => r.status === "completed"),
    notEnrolled: count((r) => r.status === "not_enrolled"), toCheck: count((r) => r.status === "to_check"),
    onTrack: count((r) => r.progress === "on_track"), behind: count((r) => r.progress === "behind"),
    notKnown: count((r) => r.progress === "not_known"),
    noStartDate: count((r) => r.status === "enrolled" && !r.startDate),
    courseEnded: count((r) => r.courseEnded), overLimit: count((r) => r.overLimit === true),
  };
}
