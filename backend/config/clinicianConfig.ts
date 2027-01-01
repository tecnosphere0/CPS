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

/**
 * §10 pt5/pt6 — role visibility for clinician profiles. FLAGGED DEFAULTS, NOT signed.
 * These document the intended visibility; the firm AUTH 06 rule (clinician = own record
 * only) is ENFORCED in code via requireClinicianSelf. The unsettled parts below are NOT
 * hard-enforced on the existing route groups yet (they would change shipped behaviour) —
 * they are recorded here to confirm.
 * ASSUMPTION TO CONFIRM (§10 pt5/pt6).
 */
/** The 10 documents of Appendix A Module 06, as the first migration puts them in the catalogue. The catalogue decides which are required. */
export const COMPLIANCE_DOC_TYPES = [
  "DPA", "NDA", "Confidentiality", "Passport", "Indemnity", "DBS",
  "Mandatory Training", "GPhC", "CCG NMP", "Prescribing Policies",
] as const;

// Module 06 section 10 pt15: file types and size of compliance documents.
export const COMPLIANCE_ALLOWED_FILE_TYPES = ["pdf", "jpg", "jpeg", "png", "doc", "docx"] as const;
export const COMPLIANCE_MAX_FILE_MB = Number(process.env.COMPLIANCE_MAX_FILE_MB) || 25;
/** One bulk upload (CMP 03): "many files" in section 10 pt8, which gives no figure. */
export const COMPLIANCE_BULK_MAX_FILES = 50;
export const COMPLIANCE_BULK_MAX_MB = 250;
/** How long a link to a compliance file works. Section 10 pt9 says "short-lived" and gives no figure. */
export const COMPLIANCE_FILE_LINK_SECONDS = 120;
// Section 10 pt15: how long expired documents are kept, and who may delete.
export const COMPLIANCE_EXPIRED_RETENTION_DAYS = 365 * 7;
export const COMPLIANCE_DELETE_ROLES = ["super_admin"] as const;

/** The bands of the expiry view, in days until expiry (section 10 pt11). A document is valid on its expiry date itself. */
export const COMPLIANCE_EXPIRY_BANDS = [
  { key: "expired", from: -Infinity, to: -1 },
  { key: "upTo7", from: 0, to: 7 },
  { key: "from8To14", from: 8, to: 14 },
  { key: "from15To30", from: 15, to: 30 },
] as const;

/**
 * Module 06 section 10 pt4: the days before expiry at which a message is sent; once a document has expired, one
 * every day until it is renewed. To the clinician (CMP 07): what a new catalogue entry starts with; the days of each
 * entry are set in the catalogue. An approved document is shown as "expiring" from the first of them.
 */
export const COMPLIANCE_REMINDER_DAYS = { document: [30, 14, 7, 0], training: [60, 30, 7, 0] };
/**
 * To the ops manager (CMP 08). ASSUMPTION TO CONFIRM: "28 days, then weekly" is read as 28, 21, 14, 7 and 0 days;
 * section 10 pt14 names the ops manager only for the day of expiry. The director gets no email.
 */
export const COMPLIANCE_MANAGEMENT_DAYS = { document: [28, 21, 14, 7, 0], training: [60, 30, 7, 0] };
/** The day of the weekly summary for Compliance and Training: Monday. ASSUMPTION TO CONFIRM: section 10 pt14 names no day. */
export const COMPLIANCE_SUMMARY_WEEKDAY = 1;
/** The daily job does not start before this hour in the UK (section 10 pt13). */
export const COMPLIANCE_JOB_HOUR = 6;
/** Who gets reminders (section 10 pt13): not inactive clinicians, and not leavers. */
export const CURRENT_CLINICIAN_STATUSES = ["active", "onboarding"];

export const CLINICIAN_ROLE_VISIBILITY = {
  // pt6 — finance is NOT named for clinician profiles (assumed excluded). NOTE: the live
  // `reader` group still includes finance; exclusion deferred until pt6 is confirmed.
  financeSeesClinicianProfiles: false,
  // pt5 — ops_manager scoped to their OWN staff (the createdBy ownership pattern). NOTE:
  // list is not yet scoped by createdBy for ops_manager; deferred until pt5 is confirmed.
  opsManagerOwnStaffOnly: true,
  // which management roles may EDIT clinician tabs (assumed: the existing writer group).
  tabEditors: ["super_admin", "director", "ops_manager"] as const,
  // clinician self-service = own record only (ENFORCED now via requireClinicianSelf).
  clinicianSelfOwnRecordOnly: true,
} as const;
