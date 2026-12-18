/**
 * config/contractConfig.ts — Module 04 (Contract Management) configuration.
 *
 * SINGLE editable source for the unsettled §10 / spec points Module 04 touches. Each value is
 * a clearly-flagged AUTHORISED WORKING DEFAULT (Ali, option b) — NOT a signed CPS/Sir decision.
 * Every default is labelled "ASSUMPTION — pending Sir/CPS confirmation" with its spec ref and
 * is restated in the Step 1 report / PR description. Mirrors config/clinicianConfig.ts.
 */

/**
 * A-pt3 [§6.1 / §10 pt3] — a contract belongs to ONE client, and that client is a PCN or a
 * Practice (one contract → one client_id). ICB/Federation-level contracts are OUT OF SCOPE for
 * this step. ASSUMPTION — pending Sir/CPS confirmation (A-pt3).
 */
export const CONTRACT_CLIENT_TYPES = ["PCN", "Practice"] as const;
export type ContractClientType = (typeof CONTRACT_CLIENT_TYPES)[number];

/**
 * CON 01 — contract types. The shipped Module 02 client `contractType` uses ARRS | EA | Direct
 * (models/PCN.ts, models/Practice.ts); adopted here for consistency.
 * ASSUMPTION — pending Sir/CPS confirmation (CON 01 type list).
 */
export const CONTRACT_TYPES = ["ARRS", "EA", "Direct"] as const;
export type ContractType = (typeof CONTRACT_TYPES)[number];

/**
 * Contract lifecycle status. `renewing` (CON 04) is entered by the renewal cron 120 days before
 * renewal_date; `renewal_due`/`expired` are derived from renewal_date + the alert windows.
 */
export const CONTRACT_STATUSES = ["draft", "active", "renewing", "renewal_due", "expired", "terminated"] as const;
export type ContractStatus = (typeof CONTRACT_STATUSES)[number];

/**
 * CON 05 — renewal/alert lead times (days before renewal_date an alert is raised).
 * ASSUMPTION — pending Sir/CPS confirmation (CON 05 alert timing).
 */
export const CONTRACT_RENEWAL_ALERT_DAYS = [90, 60, 30, 7] as const;

/**
 * CON 04 — renewal management defaults.
 * ASSUMPTION — pending Sir/CPS confirmation (CON 04 renewal defaults).
 */
export const CONTRACT_DEFAULT_RENEWAL_TERM_MONTHS = 12;
export const CONTRACT_DEFAULT_AUTO_RENEW = false;

/**
 * CON 04 / CON 05 (Step 5) — renewal workflow + alert windows.
 *   - WORKFLOW_DAYS: the renewal workflow begins this many days before renewal_date → status
 *     becomes `renewing` (A-pt5: 4 months = 120 days).
 *   - WINDOW_BUCKETS: the 30/60/90/120-day buckets surfaced for the Operations Dashboard (M13).
 * A-pt5 (FLAGGED, pending CPS): an APPROVAL step precedes ANY auto-send — the cron never auto-sends
 * an unreviewed renewal; approver role, alert recipients and frequency are pending CPS confirmation.
 */
export const CONTRACT_RENEWAL_WORKFLOW_DAYS = Math.max(1, Number(process.env.CONTRACT_RENEWAL_WORKFLOW_DAYS || 120));
export const CONTRACT_RENEWAL_WINDOW_BUCKETS = [30, 60, 90, 120] as const;

/** CON 10 — renewal presentation tracking status set. */
export const CONTRACT_RENEWAL_PRESENTATION_STATUSES = ["not_started", "in_preparation", "presented", "complete"] as const;
export type ContractRenewalPresentationStatus = (typeof CONTRACT_RENEWAL_PRESENTATION_STATUSES)[number];

/**
 * CON 02 — document repository (stored as the inline `contractDocuments[]` field on a contract;
 * A-pt4: clinician/contract agreements are STORED DOCUMENTS, not signable contract records).
 * ASSUMPTION — pending Sir/CPS confirmation (CON 02 doc-type list + file rules).
 */
export const CONTRACT_DOC_TYPES = [
  "Signed Contract", "Variation", "Schedule", "Statement of Work", "NDA", "DPA", "Other",
] as const;
export type ContractDocType = (typeof CONTRACT_DOC_TYPES)[number];
export const CONTRACT_DOC_ALLOWED_FILE_TYPES = ["pdf", "jpg", "jpeg", "png", "doc", "docx"] as const;
export const CONTRACT_DOC_MAX_FILE_MB = 25;
export const CONTRACT_DOC_STATUSES = ["missing", "uploaded", "sent_for_signing", "signed", "expired"] as const;
export type ContractDocStatus = (typeof CONTRACT_DOC_STATUSES)[number];

/**
 * CON 03 (§6.1) — CANONICAL contract signing status set per the signed spec:
 *   pending | sent | signed | expired.
 * DocuSign-native envelope states are MAPPED onto this canonical set (mapDocusignStatus); the raw
 * native value is kept separately on the contract (docusignStatusNative) for traceability.
 * FLAG for Sir: spec enum vs DocuSign-native reality — confirm this mapping or approve keeping native.
 */
export const CONTRACT_DOCUSIGN_STATUSES = ["pending", "sent", "signed", "expired"] as const;
export type ContractDocusignStatus = (typeof CONTRACT_DOCUSIGN_STATUSES)[number];

/** DocuSign-native envelope states (reference) — what the provider actually reports. */
export const CONTRACT_DOCUSIGN_NATIVE_STATUSES = [
  "unsent", "created", "sent", "delivered", "completed", "declined", "voided", "expired",
] as const;

/** Map a DocuSign-native (or already-canonical) status onto the canonical spec set (§6.1). */
export function mapDocusignStatus(native: string | null | undefined): ContractDocusignStatus {
  switch (String(native || "").toLowerCase().trim()) {
    case "sent":
    case "delivered":
      return "sent";
    case "completed":
    case "signed":
      return "signed";
    case "declined":
    case "voided":
    case "expired":
      return "expired";
    case "unsent":
    case "created":
    case "pending":
    case "":
    default:
      return "pending";
  }
}

export const CONTRACT_SIGNING_PROVIDER = (process.env.CONTRACT_SIGNING_PROVIDER || "docusign") as string;

/**
 * CON 03 (Step 4) — DocuSign provider driver, selected by env like storageService's STORAGE_DRIVER.
 *   - "mock": deterministic dev/test driver (never contacts DocuSign; never fabricates a REAL send).
 *   - "docusign"/"real": the live driver STUB — inert, throws "pending CPS" until CPS's account +
 *     credentials + templates land (§10 pt6). We do NOT default to "mock" in production, so a
 *     missing config surfaces loudly instead of silently pretending a contract was sent.
 * ASSUMPTION — pending Sir/CPS confirmation (CON 03 provider/account + webhook-vs-polling).
 */
export const CONTRACT_DOCUSIGN_DRIVER = String(
  process.env.DOCUSIGN_DRIVER || (process.env.NODE_ENV === "production" ? "docusign" : "mock")
).toLowerCase();

/** Resilience when the provider is unavailable (SOW 6): retry-with-backoff knobs. */
export const CONTRACT_DOCUSIGN_RETRY = {
  attempts: Math.max(1, Number(process.env.DOCUSIGN_RETRY_ATTEMPTS || 3)),
  baseMs: Math.max(0, Number(process.env.DOCUSIGN_RETRY_BASE_MS || 200)),
};

/**
 * CON 06 [A-pt7 / §10 pt7] — mid-contract adjustment shape, held on the ContractAdjustment
 * child: { type, basis, amount, startDate, endDate, reason, approvedBy, adjustedSpend }.
 * ASSUMPTION — pending Sir/CPS confirmation (A-pt7).
 */
export const CONTRACT_ADJUSTMENT_TYPES = ["increase", "decrease"] as const;
export type ContractAdjustmentType = (typeof CONTRACT_ADJUSTMENT_TYPES)[number];
export const CONTRACT_ADJUSTMENT_BASES = ["hours", "value"] as const;
export type ContractAdjustmentBasis = (typeof CONTRACT_ADJUSTMENT_BASES)[number];

/**
 * CON 07 [A-pt8 / §10 pt8] — required skills = structured list { skill, experienceYears, level }
 * on the contract; skill NAMES reuse the Module 03 specialisms vocabulary (currently free-text).
 * `level` competency band below is a flagged default.
 * ASSUMPTION — pending Sir/CPS confirmation (A-pt8 skill shape + level band + taxonomy source).
 */
export const CONTRACT_SKILL_LEVELS = ["junior", "experienced", "expert"] as const;
export type ContractSkillLevel = (typeof CONTRACT_SKILL_LEVELS)[number];
export const CONTRACT_SKILLS_SOURCE: "contract_record" | "clinician_taxonomy" = "contract_record";

/**
 * CON 09 [A-pt2 / §6.2 build note] — the CONTRACT record is the SOURCE OF TRUTH for value/spend;
 * the M02 PCN/Practice inline contract fields are referenced/derived, NOT duplicated or migrated
 * (M02 writers are not modified in this step). Monetary values are integer pence (see lib/money).
 * ASSUMPTION — pending Sir/CPS confirmation (A-pt2 source of truth; A-money units).
 */
export const CONTRACT_VALUE_SOURCE: "contract_record" | "client_record" = "contract_record";
export const CONTRACT_CURRENCY = "GBP";
