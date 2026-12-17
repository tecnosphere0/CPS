/**
 * config/contractRoleVisibility.ts — frontend mirror of the Module 04 contract RBAC
 * (A-pt13 [§10 pt13] FLAGGED DEFAULT, NOT a signed decision).
 *
 * The Step 2 API already REFUSES disallowed access (allowRoles + requireContractManage);
 * this hides the screens/controls a role cannot use so the UI matches. Every rule here is an
 * ASSUMPTION TO CONFIRM (§10 pt13) — change here when a decision lands.
 *
 *   super_admin / director → full access (all contracts).
 *   ops_manager            → only contracts they own (createdBy === their user id).
 *   finance                → NO contract-record screens (dashboard figures are M09/M13).
 *   clinician / others     → no access.
 */

export type ContractTabId =
  | "details" | "documents" | "adjustments" | "skills" | "clinicians" | "history";

export const CONTRACT_TAB_IDS: ContractTabId[] = [
  "details", "documents", "adjustments", "skills", "clinicians", "history",
];

const MANAGEMENT = ["super_admin", "director", "ops_manager"];
const FULL = ["super_admin", "director"];
const norm = (r?: string): string => String(r || "").toLowerCase().trim();

/** May this role reach the contract screens at all? (finance/clinician/others: no.) */
export function canSeeContracts(role: string | undefined): boolean {
  return MANAGEMENT.includes(norm(role));
}

/** May this role create/manage contracts? (ops_manager is further scoped to own records.) */
export function canManageContracts(role: string | undefined): boolean {
  return MANAGEMENT.includes(norm(role));
}

/** Tabs a role may see (intersected with the tabs actually rendered). */
export function visibleContractTabsForRole(role: string | undefined, rendered: string[]): string[] {
  return canSeeContracts(role) ? rendered : [];
}

/** Ownership test used for ops_manager scoping. */
export function ownsContract(contract: any, userId: string | undefined): boolean {
  return String(contract?.createdBy || "") === String(userId || "");
}

/** May this role view a specific contract? (ops_manager: only own.) */
export function canViewContract(role: string | undefined, contract: any, userId: string | undefined): boolean {
  const r = norm(role);
  if (!canSeeContracts(r)) return false;
  if (r === "ops_manager") return ownsContract(contract, userId);
  return true; // super_admin / director
}

/** May this role edit/delete a specific contract? (ops_manager: only own.) */
export function canEditContract(role: string | undefined, contract: any, userId: string | undefined): boolean {
  const r = norm(role);
  if (FULL.includes(r)) return true;
  if (r === "ops_manager") return ownsContract(contract, userId);
  return false;
}
