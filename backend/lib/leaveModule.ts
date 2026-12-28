/**
 * lib/leaveModule.ts: what Module 07 needs from Module 08 (Leave Management).
 *
 * STUB. Module 08 is not built (agreed build-order exception). Nothing is made up: null means "not known", which a
 * caller must show as such, never as 0 days used or as nobody absent. Module 08 replaces the object at the bottom; the
 * callers do not change. It also calls `sendAtOnce("absence_meeting", clinicianId)` when it records an absence, as
 * controllers/leaveController.ts does today.
 *
 * `absencesOn` is the one answer given before that: from the leave log of Module 03, the only place where approved
 * leave and sickness are recorded today. An absence in that log is real, so a notice about it is right. That somebody
 * is NOT in the log proves nothing, so the other two stay "not known".
 */
import { query } from "../config/db.js";

/** One day of an approved CPPE request (LVE 10). hours is null for a full day; a part day has its hours. */
export interface ApprovedCppeDay {
  clinicianId: string;
  date: string; // "YYYY-MM-DD"
  hours: number | null;
}

/** A clinician is absent: leave approved, or sickness recorded (LVE 14, rule 20). */
export interface ClinicianAbsence {
  clinicianId: string;
  kind: "leave" | "sickness";
  from: string; // "YYYY-MM-DD"
  to: string | null; // "YYYY-MM-DD", included. null = ongoing sickness (LVE 09)
}

export interface LeaveModule {
  /** The approved CPPE days, booked and taken, of these clinicians (TRN 09, TRN 10). null = not known. */
  approvedCppeDays(clinicianIds: string[]): Promise<ApprovedCppeDay[] | null>;
  /** Which of these clinicians were on approved leave or sick on every day of the period (TRN 01, TRN 08). null = not known. */
  absentThroughout(clinicianIds: string[], from: string, to: string): Promise<string[] | null>;
  /** Who is on approved leave or sick on this day (TRN 11). null = not known. */
  absencesOn(day: string): Promise<ClinicianAbsence[] | null>;
}

/** The leave of the log that takes a clinician off the rota (syncLeaveToRota). */
const LEAVE_TYPES = ["annual", "cppe", "sick"];

export const leaveModule: LeaveModule = {
  approvedCppeDays: async () => null,
  absentThroughout: async () => null,
  absencesOn: async (day) => {
    const { rows } = await query(
      `SELECT COALESCE(l.data#>>'{clinician,_id}', l.data->>'clinician') AS "clinicianId", CASE WHEN l.data->>'leaveType' = 'sick' THEN 'sickness' ELSE 'leave' END AS kind,
              left(l.data->>'startDate', 10) AS "from", left(COALESCE(NULLIF(l.data->>'endDate', ''), l.data->>'startDate'), 10) AS "to"
         FROM app_records l
        WHERE l.model = 'ClinicianLeaveEntry' AND l.data->>'approved' = 'true' AND COALESCE(NULLIF(l.data->>'leaveType', ''), 'annual') = ANY($2::text[])
          AND $1 COLLATE "C" BETWEEN left(l.data->>'startDate', 10) AND left(COALESCE(NULLIF(l.data->>'endDate', ''), l.data->>'startDate'), 10)`, [day, LEAVE_TYPES]);
    return rows;
  },
};
