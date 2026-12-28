/**
 * lib/leaveModule.ts: what Module 07 needs from Module 08 (Leave Management).
 *
 * STUB. Module 08 is not built (agreed build-order exception). Nothing is worked out from other data and
 * nothing is made up: null means "not known", which a caller must show as such, never as 0 days used or
 * as nobody absent. Module 08 replaces the object at the bottom; the callers do not change.
 */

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
  /** Calls the listener for each absence (TRN 11). false = no event will ever come, so rule 20 is not active. */
  onAbsence(listener: (absence: ClinicianAbsence) => Promise<void>): boolean;
}

export const leaveModule: LeaveModule = {
  approvedCppeDays: async () => null,
  absentThroughout: async () => null,
  onAbsence: () => false,
};
