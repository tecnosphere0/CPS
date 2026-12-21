/**
 * config/contractRoleVisibility.ts — frontend mirror of the Module 04 contract RBAC
 * (§10 pt13, CONFIRMED 16 Dec).
 *
 * The API enforces access (allowRoles + requireContractManage); this hides the screens/controls a
 * role cannot use so the UI matches the server.
 *
 *   super_admin → everything.
 *   ops_manager → views all contracts; creates; edits the contracts they are RESPONSIBLE for
 *                 (responsibleOpsManager === their user id).
 *   director    → views all + approves renewals; cannot create/edit/delete.
 *   finance     → read-only to contract records (details, adjustments, history); no create/edit.
 *   clinician / compliance_training / workforce → no access.
 */

export type ContractTabId =
  | "details" | "documents" | "adjustments" | "skills" | "clinicians" | "history";

export const CONTRACT_TAB_IDS: ContractTabId[] = [
  "details", "documents", "adjustments", "skills", "clinicians", "history",
];

const VIEW_ROLES = ["super_admin", "director", "ops_manager", "finance"];
const CREATE_ROLES = ["super_admin", "ops_manager"]; // director cannot create
const RENEWAL_APPROVE_ROLES = ["super_admin", "director"]; // §10 pt13 — director approves renewals
// finance is read-only to contract RECORDS: details (value/spend), adjustments (mid-changes), history.
const FINANCE_TABS: string[] = ["details", "adjustments", "history"];
const norm = (r?: string): string => String(r || "").toLowerCase().trim();

/** May this role reach the contract screens at all? (clinician/compliance/workforce: no.) */
export function canSeeContracts(role: string | undefined): boolean {
  return VIEW_ROLES.includes(norm(role));
}

/** May this role create contracts / see the create + edit controls? (not director, not finance.) */
export function canManageContracts(role: string | undefined): boolean {
  return CREATE_ROLES.includes(norm(role));
}

/**
 * May this role approve a renewal, and only on a contract that is actually `renewing`?
 * §10 pt13 (CONFIRMED 16 Dec): director approves renewals (super_admin can do everything).
 * The button must NOT show for ops_manager/finance, nor on a non-renewing contract.
 */
export function canApproveRenewal(role: string | undefined, contract: any): boolean {
  if (!RENEWAL_APPROVE_ROLES.includes(norm(role))) return false;
  return String(contract?.status || "").toLowerCase() === "renewing";
}

/** Tabs a role may see (intersected with the tabs actually rendered). */
export function visibleContractTabsForRole(role: string | undefined, rendered: string[]): string[] {
  const r = norm(role);
  if (!canSeeContracts(r)) return [];
  if (r === "finance") return rendered.filter((t) => FINANCE_TABS.includes(t));
  return rendered; // super_admin / director / ops_manager see all tabs
}

/** Ownership test used for ops_manager edit-scoping (§10 pt14 — the responsible ops manager). */
export function ownsContract(contract: any, userId: string | undefined): boolean {
  return String(contract?.responsibleOpsManager || "") === String(userId || "");
}

/** May this role view a specific contract? All permitted roles view all contracts (§10 pt13). */
export function canViewContract(role: string | undefined, _contract: any, _userId: string | undefined): boolean {
  return canSeeContracts(role);
}

/** May this role edit/delete a specific contract? super_admin: all; ops_manager: responsible-only; others: no. */
export function canEditContract(role: string | undefined, contract: any, userId: string | undefined): boolean {
  const r = norm(role);
  if (r === "super_admin") return true;
  if (r === "ops_manager") return ownsContract(contract, userId);
  return false; // director (approve only), finance (read-only), everyone else
}
