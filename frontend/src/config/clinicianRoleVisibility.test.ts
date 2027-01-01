import { describe, it, expect } from "vitest";
import { visibleTabsForRole, canSeeLeaveBalance, isLaterModuleTab, LATER_MODULE_TAB_IDS, canSeeCoverSearch, canSeeCombinedLeaveBalance, canSetOwnAvailability, canManageCompliance, COMPLIANCE_VIEW_ROLES } from "./clinicianRoleVisibility";
import { sidebarConfig } from "../data/sidebarConfig";

const RENDERED = ["basic", "compliance", "history", "projects", "calendar", "supervision", "cppe", "onboarding", "scope"];

describe("clinician role-based tab visibility (§10 pt5/pt6 flagged defaults)", () => {
  it("management roles see every rendered tab", () => {
    for (const r of ["super_admin", "director", "ops_manager"]) {
      expect(visibleTabsForRole(r, RENDERED)).toEqual(RENDERED);
    }
  });

  it("a clinician (own record only) sees all rendered tabs", () => {
    expect(visibleTabsForRole("clinician", RENDERED)).toEqual(RENDERED);
  });

  it("finance sees NO clinician-profile tabs (pt6 assumption)", () => {
    expect(visibleTabsForRole("finance", RENDERED)).toEqual([]);
  });

  it("compliance_training sees only basic/compliance/scope/supervision/cppe", () => {
    expect(visibleTabsForRole("compliance_training", RENDERED)).toEqual(["basic", "compliance", "supervision", "cppe", "scope"]);
  });

  it("workforce sees only basic/compliance/scope/calendar/supervision/cppe", () => {
    expect(visibleTabsForRole("workforce", RENDERED)).toEqual(["basic", "compliance", "calendar", "supervision", "cppe", "scope"]);
  });

  it("an unknown role sees only basic", () => {
    expect(visibleTabsForRole("mystery", RENDERED)).toEqual(["basic"]);
  });

  it("CLN 06/AUTH 08 — a clinician never sees leave balances; management does", () => {
    expect(canSeeLeaveBalance("clinician")).toBe(false);
    expect(canSeeLeaveBalance("super_admin")).toBe(true);
    expect(canSeeLeaveBalance("ops_manager")).toBe(true);
  });

  it("Module 06 — only super_admin and compliance_training manage compliance", () => {
    for (const r of ["super_admin", "compliance_training"]) expect(canManageCompliance(r)).toBe(true);
    for (const r of ["director", "ops_manager", "workforce", "finance", "clinician", undefined]) expect(canManageCompliance(r)).toBe(false);
  });

  it("Module 06 — finance and clinicians do not get the compliance overview; everyone who does has it in the menu", () => {
    for (const r of ["finance", "clinician"]) expect(COMPLIANCE_VIEW_ROLES).not.toContain(r);
    const inMenu = (role: string) => sidebarConfig[role].flatMap((s) => s.items).some((i) => i.path === "/dashboard/compliance");
    for (const r of COMPLIANCE_VIEW_ROLES) expect([r, inMenu(r)]).toEqual([r, true]);
    for (const r of ["finance", "clinician"]) expect([r, inMenu(r)]).toEqual([r, false]);
  });

  it("later-module tabs are flagged (empty state until their module ships)", () => {
    expect(LATER_MODULE_TAB_IDS).toEqual(["calendar", "onboarding"]);
    expect(isLaterModuleTab("cppe")).toBe(false);
    expect(isLaterModuleTab("basic")).toBe(false);
  });

  it("Step 5 — cover search is management/ops only; a clinician cannot see it", () => {
    expect(canSeeCoverSearch("ops_manager")).toBe(true);
    expect(canSeeCoverSearch("super_admin")).toBe(true);
    expect(canSeeCoverSearch("clinician")).toBe(false);
    expect(canSeeCoverSearch("finance")).toBe(false);
  });

  it("Step 5 — combined leave balance is never visible to a clinician", () => {
    expect(canSeeCombinedLeaveBalance("ops_manager")).toBe(true);
    expect(canSeeCombinedLeaveBalance("finance")).toBe(true);
    expect(canSeeCombinedLeaveBalance("clinician")).toBe(false);
  });

  it("Step 5 — a clinician (own record) or management may set availability", () => {
    expect(canSetOwnAvailability("clinician")).toBe(true);
    expect(canSetOwnAvailability("ops_manager")).toBe(true);
    expect(canSetOwnAvailability("finance")).toBe(false);
  });
});
