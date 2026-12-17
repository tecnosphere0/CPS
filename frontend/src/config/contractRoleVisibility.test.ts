import { describe, it, expect } from "vitest";
import {
  CONTRACT_TAB_IDS, canSeeContracts, canManageContracts,
  visibleContractTabsForRole, ownsContract, canViewContract, canEditContract,
} from "./contractRoleVisibility";

/**
 * Frontend mirror of the Module 04 contract RBAC (A-pt13 FLAGGED DEFAULT).
 * The API already refuses disallowed access; these tests pin the UI-gating mirror so
 * the two never drift: management sees contracts, ops is own-only, finance/clinician blocked.
 */

const C_OPS = { createdBy: "ops-1" };          // owned by ops-1
const C_OTHER = { createdBy: "ops-2" };        // owned by someone else

describe("canSeeContracts", () => {
  it("allows management roles", () => {
    expect(canSeeContracts("super_admin")).toBe(true);
    expect(canSeeContracts("director")).toBe(true);
    expect(canSeeContracts("ops_manager")).toBe(true);
  });
  it("blocks finance (figures live in M09/M13), clinician and others", () => {
    expect(canSeeContracts("finance")).toBe(false);
    expect(canSeeContracts("clinician")).toBe(false);
    expect(canSeeContracts("training")).toBe(false);
    expect(canSeeContracts(undefined)).toBe(false);
    expect(canSeeContracts("")).toBe(false);
  });
  it("is case- and whitespace-insensitive", () => {
    expect(canSeeContracts(" Super_Admin ")).toBe(true);
    expect(canSeeContracts("FINANCE")).toBe(false);
  });
});

describe("canManageContracts", () => {
  it("mirrors canSeeContracts for management roles", () => {
    expect(canManageContracts("ops_manager")).toBe(true);
    expect(canManageContracts("director")).toBe(true);
    expect(canManageContracts("finance")).toBe(false);
    expect(canManageContracts("clinician")).toBe(false);
  });
});

describe("visibleContractTabsForRole", () => {
  it("returns the rendered tabs for a permitted role", () => {
    expect(visibleContractTabsForRole("super_admin", CONTRACT_TAB_IDS as string[]))
      .toEqual(CONTRACT_TAB_IDS);
  });
  it("returns no tabs for a blocked role (finance/clinician)", () => {
    expect(visibleContractTabsForRole("finance", CONTRACT_TAB_IDS as string[])).toEqual([]);
    expect(visibleContractTabsForRole("clinician", CONTRACT_TAB_IDS as string[])).toEqual([]);
  });
  it("never widens beyond the rendered set", () => {
    expect(visibleContractTabsForRole("director", ["details", "history"])).toEqual(["details", "history"]);
  });
});

describe("ownsContract", () => {
  it("matches on createdBy", () => {
    expect(ownsContract(C_OPS, "ops-1")).toBe(true);
    expect(ownsContract(C_OPS, "ops-2")).toBe(false);
  });
  it("is false for missing ids rather than matching empty-to-empty loosely", () => {
    expect(ownsContract({}, "ops-1")).toBe(false);
    expect(ownsContract(C_OPS, undefined)).toBe(false);
  });
});

describe("canViewContract", () => {
  it("lets super_admin/director view any contract", () => {
    expect(canViewContract("super_admin", C_OTHER, "x")).toBe(true);
    expect(canViewContract("director", C_OTHER, "x")).toBe(true);
  });
  it("lets ops_manager view only their own", () => {
    expect(canViewContract("ops_manager", C_OPS, "ops-1")).toBe(true);
    expect(canViewContract("ops_manager", C_OTHER, "ops-1")).toBe(false);
  });
  it("blocks finance and clinician outright", () => {
    expect(canViewContract("finance", C_OPS, "ops-1")).toBe(false);
    expect(canViewContract("clinician", C_OPS, "ops-1")).toBe(false);
  });
});

describe("canEditContract", () => {
  it("lets super_admin/director edit any contract", () => {
    expect(canEditContract("super_admin", C_OTHER, "x")).toBe(true);
    expect(canEditContract("director", C_OTHER, "x")).toBe(true);
  });
  it("lets ops_manager edit only their own", () => {
    expect(canEditContract("ops_manager", C_OPS, "ops-1")).toBe(true);
    expect(canEditContract("ops_manager", C_OTHER, "ops-1")).toBe(false);
  });
  it("blocks finance, clinician and unknown roles", () => {
    expect(canEditContract("finance", C_OPS, "ops-1")).toBe(false);
    expect(canEditContract("clinician", C_OPS, "ops-1")).toBe(false);
    expect(canEditContract(undefined, C_OPS, "ops-1")).toBe(false);
  });
});
