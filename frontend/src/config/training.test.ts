import { describe, it, expect } from "vitest";
import { refusalText, sessionStatusLabel, sessionTitle, sessionTypeLabel, statusesFor, trainingAccess } from "./training";
import { fmtDate } from "../lib/formatters";
import { visibleTabsForRole } from "./clinicianRoleVisibility";

describe("Module 07: who may do what on the screens (section 4)", () => {
  it.each([
    ["super_admin",         { manage: true,  changeRag: true,  readContent: true,  remove: true }],
    ["compliance_training", { manage: true,  changeRag: true,  readContent: true,  remove: false }],
    ["director",            { manage: false, changeRag: false, readContent: true,  remove: false }],
    ["ops_manager",         { manage: false, changeRag: false, readContent: false, remove: false }],
    ["workforce",           { manage: false, changeRag: true,  readContent: false, remove: false }],
    ["clinician",           { manage: false, changeRag: false, readContent: true,  remove: false }],
    ["finance",             { manage: false, changeRag: false, readContent: false, remove: false }],
    [undefined,             { manage: false, changeRag: false, readContent: false, remove: false }],
  ])("%s", (role, access) => expect(trainingAccess(role)).toEqual(access));

  it("every role that sees supervision has the tabs, and finance has none", () => {
    const tabs = ["supervision", "cppe"];
    for (const r of ["super_admin", "compliance_training", "director", "ops_manager", "workforce"]) expect([r, visibleTabsForRole(r, tabs)]).toEqual([r, tabs]);
    expect(visibleTabsForRole("finance", tabs)).toEqual([]);
  });

  it("an older entry is not given a type or an attendance it never had", () => {
    expect([sessionTypeLabel(null), sessionStatusLabel(null)]).toEqual(["Type not recorded", "Older entry"]);
    expect([sessionTypeLabel("remote"), sessionStatusLabel("missed")]).toEqual(["Remote", "Missed"]);
  });

  it("a month without a session is named by its month, and cannot be marked as booked or attended", () => {
    expect(["2026-11", "2027-01"].map((emptyMonth) => sessionTitle({ emptyMonth, scheduledDate: null }))).toEqual(["November 2026", "January 2027"]);
    expect(sessionTitle({ emptyMonth: null, scheduledDate: "2026-11-05" })).toBe(fmtDate("2026-11-05"));
    expect(statusesFor({ emptyMonth: "2026-11" }).map(([key]) => key)).toEqual(["missed", "cancelled"]);
    expect(statusesFor({ emptyMonth: null }).map(([key]) => key)).toEqual(["booked", "attended", "missed", "cancelled"]);
  });

  it("a refusal says which field is wrong", () => {
    const err = (data: any) => ({ response: { data } });
    expect(refusalText(err({ message: "Request validation failed", errors: [{ field: "reason", message: "A reason is required" }] }), "x")).toBe("A reason is required");
    expect(refusalText(err({ message: "The reflection is submitted and locked" }), "x")).toBe("The reflection is submitted and locked");
    expect(refusalText(new Error("network"), "Try again")).toBe("Try again");
  });
});
