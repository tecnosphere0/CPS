/**
 * config/clinicianConfig.ts — Module 03 (Clinician Management) configuration.
 *
 * SINGLE editable source for the §10 UNSETTLED points. Each value below is a
 * clearly-flagged SENSIBLE DEFAULT, NOT a signed CPS/Sir decision. Change here when a
 * decision lands; every "ASSUMPTION TO CONFIRM" is listed in the Step 1 report.
 */

/** §6.1 clinician type (CLN 01). */
export const CLINICIAN_TYPES = ["technician", "ip", "pharmacist"] as const;
export type ClinicianType = (typeof CLINICIAN_TYPES)[number];

/** §6.1 clinician record status. */
export const CLINICIAN_STATUSES = ["active", "inactive", "onboarding"] as const;
export type ClinicianStatus = (typeof CLINICIAN_STATUSES)[number];

/**
 * §10 pt2 — contract-type. §6.1 lists employment types below. MULTIPLICITY (a clinician
 * holding one vs several contract-types) is UNSETTLED → default SINGLE.
 * NOTE: shipped seed/data currently use the CLIENT contract enum (ARRS/EA/Direct) for
 * this field — whether clinician contract-type is the employment-type (as §6.1 states) or
 * the client-contract value is itself part of this assumption.
 * ASSUMPTION TO CONFIRM (§10 pt2).
 */
export const CLINICIAN_CONTRACT_TYPES = ["employed", "contractor", "limited_company"] as const;
export type ClinicianContractType = (typeof CLINICIAN_CONTRACT_TYPES)[number];
export const CLINICIAN_CONTRACT_MULTIPLE = false; // ASSUME single contract-type per clinician

/**
 * §10 pt3 — required Basic-Info fields + who is reminded when they are incomplete.
 * ASSUMPTION TO CONFIRM (§10 pt3).
 */
export const BASIC_INFO_REQUIRED_FIELDS = ["fullName", "clinicianType", "gphcNumber", "contractType"] as const;
export const BASIC_INFO_REMINDER_RECIPIENTS = ["ops_manager"] as const;

/**
 * §10 pt8 — CPPE deadlines. ASSUMED 28-day enrolment window + 18-month completion window.
 * ASSUMPTION TO CONFIRM (§10 pt8).
 */
export const CPPE_ENROL_DEADLINE_DAYS = 28;
export const CPPE_COMPLETE_DEADLINE_MONTHS = 18;

/**
 * §10 pt9 — availability shape. ASSUMED a recurring weekly pattern (days + hours), not a
 * date-by-date calendar. ASSUMPTION TO CONFIRM (§10 pt9).
 */
export const AVAILABILITY_SHAPE: "weekly" | "dates" = "weekly";

/**
 * §10 pt10 — source of clinical-systems / competencies / client-history. ASSUMED these
 * live on the clinician record + its child models (ClinicianScopeOfPractice,
 * ClinicianClientHistory), not pulled from an external system.
 * ASSUMPTION TO CONFIRM (§10 pt10).
 */
export const CLINICAL_DATA_SOURCE: "clinician_record" | "external" = "clinician_record";
