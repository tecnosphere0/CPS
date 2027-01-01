/**
 * config/clinicianRoleVisibility.ts — frontend mirror of the backend
 * CLINICIAN_ROLE_VISIBILITY (§10 pt5/pt6 FLAGGED DEFAULTS, NOT a signed decision).
 *
 * Drives which clinician-profile tabs a role sees. The Step 2 API already REFUSES
 * disallowed access; this hides the tabs in the UI too. Every rule here is an
 * ASSUMPTION TO CONFIRM (§10 pt5/pt6) — change here when a decision lands.
 */

export type ClinicianTabId =
  | "basic" | "skills" | "compliance" | "scope" | "history"
  | "calendar" | "supervision" | "cppe" | "onboarding" | "projects";

/** Live this phase (CLN 02–10): Basic Info, Skills, Compliance, Scope, Client History. */
export const LIVE_TAB_IDS: ClinicianTabId[] = ["basic", "skills", "compliance", "scope", "history", "projects", "supervision", "cppe"];

/** Owning module not shipped yet → layout + empty state, NO fake data (§2.2). */
export const LATER_MODULE_TAB_IDS: ClinicianTabId[] = ["calendar", "onboarding"];

/** Which module owns the full view of each later-module tab (shown as a small indicator). */
export const LATER_MODULE_OWNER: Record<string, string> = {
  calendar:    "Module 08 (Calendar & Leave)",
  onboarding:  "Module 11 (Onboarding & IT)",
};

const MANAGEMENT = ["super_admin", "director", "ops_manager"];

/**
 * Tabs a role may see (intersected with the tabs actually rendered).
 * - management + clinician (own record only): all rendered tabs
 * - finance: none (§10 pt6 ASSUMPTION — finance not named for clinician profiles)
 * - compliance_training: basic/compliance/scope/supervision/cppe
 * - workforce: basic/compliance/scope/calendar/supervision/cppe
 *   (supervision and CPPE: Module 07 section 4, decided 24 December 2026; what each sees there is in config/training.ts)
 */
export function visibleTabsForRole(role: string | undefined, rendered: string[]): string[] {
  const r = String(role || "").toLowerCase();
  if (MANAGEMENT.includes(r)) return rendered;
  if (r === "clinician") return rendered; // own record only — enforced by API/route guard
  if (r === "compliance_training" || r === "training")
    return rendered.filter((t) => ["basic", "compliance", "scope", "supervision", "cppe"].includes(t));
  if (r === "workforce" || r === "workforce_manager")
    return rendered.filter((t) => ["basic", "compliance", "scope", "calendar", "supervision", "cppe"].includes(t));
  if (r === "finance") return []; // §10 pt6 ASSUMPTION (flagged)
  return rendered.filter((t) => t === "basic");
}

/** CLN 06 / AUTH 08 — a clinician must NEVER see leave balances. */
export function canSeeLeaveBalance(role: string | undefined): boolean {
  return String(role || "").toLowerCase() !== "clinician";
}

/** Step 5 role gates (mirror the backend route guards; API also enforces). */
const MGMT = ["super_admin", "director", "ops_manager"];

/** Ops cover search — management/ops only (hidden from clinician). */
export function canSeeCoverSearch(role: string | undefined): boolean {
  return MGMT.includes(String(role || "").toLowerCase());
}

/** Combined leave balance — MANAGEMENT ONLY; never a clinician. */
export function canSeeCombinedLeaveBalance(role: string | undefined): boolean {
  const r = String(role || "").toLowerCase();
  return r !== "clinician" && (MGMT.includes(r) || ["finance", "training_manager", "workforce_manager", "compliance_training", "workforce", "training"].includes(r));
}

/** Setting own availability — a clinician (own record) or management. */
export function canSetOwnAvailability(role: string | undefined): boolean {
  const r = String(role || "").toLowerCase();
  return r === "clinician" || MGMT.includes(r);
}

/** Module 06 section 4: review, upload for a clinician, assign groups and edit the catalogue. */
export function canManageCompliance(role: string | undefined): boolean {
  return ["super_admin", "compliance_training", "training"].includes(String(role || "").toLowerCase());
}

/** Module 06 section 4: the compliance of clinicians on screen. An ops_manager gets their own staff; finance has no access. */
export const COMPLIANCE_VIEW_ROLES = ["super_admin", "compliance_training", "ops_manager", "workforce", "director"];

export function isLaterModuleTab(id: string): boolean {
  return (LATER_MODULE_TAB_IDS as string[]).includes(id);
}
