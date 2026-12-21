import { describe, it, expect } from "vitest";
import {
  CONTRACT_TAB_IDS, canSeeContracts, canManageContracts,
  visibleContractTabsForRole, ownsContract, canViewContract, canEditContract,
  canApproveRenewal,
} from "./contractRoleVisibility";

/**
 * Frontend mirror of the Module 04 contract RBAC (§10 pt13, CONFIRMED 16 Dec):
 * finance read-only; ops views all + edits responsible-only; director views all + approves renewals
 * (no edit); super_admin everything; clinician/compliance/workforce blocked. Ownership = responsibleOpsManager.
 */

const C_OPS = { responsibleOpsManager: "ops-1" };   // the responsible ops manager is ops-1
const C_OTHER = { responsibleOpsManager: "ops-2" };  // someone else is responsible

describe("canSeeContracts", () => {
  it("allows the four permitted roles (incl. finance read-only)", () => {
    expect(canSeeContracts("super_admin")).toBe(true);
    expect(canSeeContracts("director")).toBe(true);
    expect(canSeeContracts("ops_manager")).toBe(true);
    expect(canSeeContracts("finance")).toBe(true);
  });
  it("blocks clinician, compliance/training, workforce and unknown", () => {
    expect(canSeeContracts("clinician")).toBe(false);
    expect(canSeeContracts("training")).toBe(false);
    expect(canSeeContracts("workforce")).toBe(false);
    expect(canSeeContracts(undefined)).toBe(false);
    expect(canSeeContracts("")).toBe(false);
  });
  it("is case- and whitespace-insensitive", () => {
    expect(canSeeContracts(" Super_Admin ")).toBe(true);
    expect(canSeeContracts("CLINICIAN")).toBe(false);
  });
});

describe("canManageContracts (create/edit controls)", () => {
  it("allows super_admin + ops_manager; blocks director + finance", () => {
    expect(canManageContracts("super_admin")).toBe(true);
    expect(canManageContracts("ops_manager")).toBe(true);
    expect(canManageContracts("director")).toBe(false); // director cannot create/edit
    expect(canManageContracts("finance")).toBe(false);
    expect(canManageContracts("clinician")).toBe(false);
  });
});

describe("visibleContractTabsForRole", () => {
  it("returns all rendered tabs for a management role", () => {
    expect(visibleContractTabsForRole("super_admin", CONTRACT_TAB_IDS as string[])).toEqual(CONTRACT_TAB_IDS);
    expect(visibleContractTabsForRole("ops_manager", CONTRACT_TAB_IDS as string[])).toEqual(CONTRACT_TAB_IDS);
  });
  it("gives finance only the read-only record tabs (details, adjustments, history)", () => {
    expect(visibleContractTabsForRole("finance", CONTRACT_TAB_IDS as string[]))
      .toEqual(["details", "adjustments", "history"]);
  });
  it("returns no tabs for a blocked role", () => {
    expect(visibleContractTabsForRole("clinician", CONTRACT_TAB_IDS as string[])).toEqual([]);
  });
  it("never widens beyond the rendered set", () => {
    expect(visibleContractTabsForRole("director", ["details", "history"])).toEqual(["details", "history"]);
  });
});

describe("ownsContract", () => {
  it("matches on responsibleOpsManager", () => {
    expect(ownsContract(C_OPS, "ops-1")).toBe(true);
    expect(ownsContract(C_OPS, "ops-2")).toBe(false);
  });
  it("is false for missing ids rather than matching empty-to-empty loosely", () => {
    expect(ownsContract({}, "ops-1")).toBe(false);
    expect(ownsContract(C_OPS, undefined)).toBe(false);
  });
});

describe("canViewContract", () => {
  it("lets every permitted role view any contract (view all, §10 pt13)", () => {
    expect(canViewContract("super_admin", C_OTHER, "x")).toBe(true);
    expect(canViewContract("director", C_OTHER, "x")).toBe(true);
    expect(canViewContract("ops_manager", C_OTHER, "ops-1")).toBe(true); // ops views all now
    expect(canViewContract("finance", C_OTHER, "x")).toBe(true);
  });
  it("blocks clinician and unknown roles", () => {
    expect(canViewContract("clinician", C_OPS, "ops-1")).toBe(false);
    expect(canViewContract(undefined, C_OPS, "ops-1")).toBe(false);
  });
});

describe("canEditContract", () => {
  it("lets super_admin edit any contract", () => {
    expect(canEditContract("super_admin", C_OTHER, "x")).toBe(true);
  });
  it("lets ops_manager edit only the contracts they are responsible for", () => {
    expect(canEditContract("ops_manager", C_OPS, "ops-1")).toBe(true);
    expect(canEditContract("ops_manager", C_OTHER, "ops-1")).toBe(false);
  });
  it("blocks director (approve only), finance (read-only) and unknown roles", () => {
    expect(canEditContract("director", C_OTHER, "x")).toBe(false);
    expect(canEditContract("finance", C_OPS, "ops-1")).toBe(false);
    expect(canEditContract("clinician", C_OPS, "ops-1")).toBe(false);
    expect(canEditContract(undefined, C_OPS, "ops-1")).toBe(false);
  });
});

describe("canApproveRenewal (FIX 5 — Approve button gating)", () => {
  const RENEWING = { status: "renewing" };
  const ACTIVE = { status: "active" };

  it("shows for director + super_admin ONLY on a renewing contract", () => {
    expect(canApproveRenewal("director", RENEWING)).toBe(true);
    expect(canApproveRenewal("super_admin", RENEWING)).toBe(true);
  });
  it("never shows on a non-renewing contract, even for director/super_admin", () => {
    expect(canApproveRenewal("director", ACTIVE)).toBe(false);
    expect(canApproveRenewal("super_admin", ACTIVE)).toBe(false);
    expect(canApproveRenewal("director", {})).toBe(false);
  });
  it("never shows for ops_manager, finance or anyone else (even on renewing)", () => {
    expect(canApproveRenewal("ops_manager", RENEWING)).toBe(false);
    expect(canApproveRenewal("finance", RENEWING)).toBe(false);
    expect(canApproveRenewal("clinician", RENEWING)).toBe(false);
    expect(canApproveRenewal(undefined, RENEWING)).toBe(false);
  });
  it("is case-insensitive on role and status", () => {
    expect(canApproveRenewal(" Director ", { status: "RENEWING" })).toBe(true);
  });
});
