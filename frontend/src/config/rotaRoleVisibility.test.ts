import { describe, it, expect } from "vitest";
import { ROTA_VIEW_ROLES, canConfirmRota, canDeleteShift, canEditRota, canGenerateRota, canSendRota, canSetSendDate, canViewBreakdown, canViewGaps } from "./rotaRoleVisibility";

const ROLES = ["super_admin", "ops_manager", "workforce", "director", "finance", "compliance_training", "training", "clinician", ""];
const allowed = (can: (role: string) => boolean) => ROLES.filter(can);

describe("rota controls per role (Module 05 §10 pt12)", () => {
  it("compliance_training, under any of its names, and clinician do not reach the rota screens", () => {
    expect(ROLES.filter((r) => ROTA_VIEW_ROLES.includes(r))).toEqual(["super_admin", "ops_manager", "workforce", "director", "finance"]);
    expect(ROTA_VIEW_ROLES).not.toContain("training_manager");
  });
  it("workforce edits but does not generate or send; director and finance only read", () => {
    expect(allowed(canEditRota)).toEqual(["super_admin", "ops_manager", "workforce"]);
    expect(allowed(canGenerateRota)).toEqual(["super_admin", "ops_manager"]);
    expect(allowed(canSendRota)).toEqual(["super_admin", "ops_manager"]);
    expect(canEditRota("workforce_manager")).toBe(true);
  });
  it("finance does not see the gap screens or the daily breakdown; workforce confirms; the send date is an admin setting", () => {
    expect(allowed(canViewGaps)).toEqual(["super_admin", "ops_manager", "workforce", "director"]);
    expect(allowed(canViewBreakdown)).toEqual(["super_admin", "ops_manager", "workforce", "director"]);
    expect(allowed(canConfirmRota)).toEqual(["super_admin", "ops_manager", "workforce"]);
    expect(allowed(canSetSendDate)).toEqual(["super_admin"]);
  });
  it("only super_admin deletes a past shift", () => {
    const on = (date: string) => allowed((r) => canDeleteShift(r, date, "2027-02-02"));
    expect(on("2027-02-01")).toEqual(["super_admin"]);
    expect(on("2027-02-02T00:00:00.000Z")).toEqual(["super_admin", "ops_manager"]);
  });
});
