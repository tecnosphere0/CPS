import { describe, it, expect } from "vitest";
import {
  TRAINING_PAGES, calendarNote, cppeDays, cppeFlags, olderEntriesText, refusalText, sessionStatusLabel, sessionTitle, sessionTypeLabel, statusesFor, trainingAccess,
} from "./training";
import { sidebarConfig } from "../data/sidebarConfig";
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

  it.each([
    ["super_admin",         ["tracker", "missedLog", "remote", "competencies", "cppe", "mhra", "resources"]],
    ["compliance_training", ["tracker", "missedLog", "remote", "competencies", "cppe", "mhra", "resources"]],
    ["director",            ["tracker", "missedLog", "remote", "competencies", "cppe", "mhra", "resources"]],
    ["ops_manager",         ["tracker", "missedLog", "remote", "cppe", "resources"]],
    ["workforce",           ["tracker", "cppe", "resources"]],
    ["clinician",           []],
    ["finance",             []],
  ] as [string, (keyof typeof TRAINING_PAGES)[]][])("the menu of %s has the training screens it may open, and no other", (role, pages) => {
    const paths = Object.values(TRAINING_PAGES).map((p) => p.path);
    const inMenu = sidebarConfig[role].flatMap((s) => s.items.flatMap((i) => [i.path, ...(i.children ?? []).map((c) => c.path)])).filter((p) => p && paths.includes(p));
    expect([...inMenu].sort()).toEqual(pages.map((p) => TRAINING_PAGES[p].path).sort());
    for (const [page, { roles }] of Object.entries(TRAINING_PAGES)) if (page !== "session") expect([page, roles.includes(role)]).toEqual([page, pages.includes(page as any)]);
  });

  it("only who may read notes and documents gets the page of a session", () => {
    for (const r of ["super_admin", "compliance_training", "director", "ops_manager", "workforce", "finance", "clinician"])
      expect([r, TRAINING_PAGES.session.roles.includes(r)]).toEqual([r, r !== "clinician" && trainingAccess(r).readContent]);
  });

  it("the calendar is told apart from the status, and one that cannot be read says nothing about the session", () => {
    expect(calendarNote({ calendarStatus: "removed" })).toBe("Cancelled in the calendar");
    expect(calendarNote({ calendarStatus: "moved", calendarDay: "2026-12-30" })).toBe(`Moved to ${fmtDate("2026-12-30")} in the calendar`);
    expect(calendarNote({ calendarStatus: "in_calendar", calendarFailed: true })).toBe("The supervisor's calendar cannot be read");
    expect(calendarNote({ calendarStatus: null })).toBeNull();
  });

  it("CPPE days that are not known are never shown as a number", () => {
    expect(cppeDays({ daysKnown: false, daysUsed: null, daysLeft: null, maxDays: 28 })).toBe("Not known");
    expect(cppeDays({ daysKnown: true, daysUsed: 10, daysLeft: 18, daysBooked: 0, partDays: 0, maxDays: 28 })).toBe("10 used, 18 left of 28");
    expect(cppeDays({ daysKnown: true, daysUsed: 10, daysLeft: 18, daysBooked: 2, partDays: 1, maxDays: 28 })).toBe("10 used, 18 left of 28 · 2 booked · 1 part day not counted");
  });

  it("CPPE flags: over the maximum only when that is certain", () => {
    expect(cppeFlags({ status: "enrolled", startDate: "2026-01-01", overLimit: null, maxDays: 28 })).toEqual([]);
    expect(cppeFlags({ status: "enrolled", startDate: null, overLimit: true, maxDays: 28, courseEnded: true, noDatesSince: "2026-12-01" }))
      .toEqual(["No start date", "More than 28 days", "Course time is over", "No CPPE date for more than a month"]);
    expect(cppeFlags({ status: "enrolled", startDate: "2026-01-01", daysBeforeMissing: true })).toEqual(["Days used before they were counted here are not entered"]);
  });

  it("an older entry is not given a type or an attendance it never had", () => {
    expect([sessionTypeLabel(null), sessionStatusLabel(null)]).toEqual(["Type not recorded", "Older entry, attendance not recorded"]);
    expect(olderEntriesText({ count: 2, last: "2026-09-05" })).toBe(`2 older entries from before the tracker, without a status. The last is of ${fmtDate("2026-09-05")}`);
    expect(olderEntriesText({ count: 1, last: null })).toBe("1 older entry from before the tracker, without a status");
    expect([sessionTypeLabel("remote"), sessionStatusLabel("missed")]).toEqual(["Remote", "Missed"]);
  });

  it("a month without a session is named by its month, and cannot be marked as booked or attended", () => {
    expect(["2026-11", "2027-01"].map((emptyMonth) => sessionTitle({ emptyMonth, scheduledDate: null }))).toEqual(["November 2026", "January 2027"]);
    expect(sessionTitle({ emptyMonth: null, scheduledDate: "2026-11-05" })).toBe(fmtDate("2026-11-05"));
    expect(statusesFor({ emptyMonth: "2026-11" }, "2026-12-09").map(([key]) => key)).toEqual(["missed", "cancelled"]);
    for (const scheduledDate of ["2026-12-08", "2026-12-09"]) expect(statusesFor({ scheduledDate }, "2026-12-09").map(([key]) => key)).toEqual(["booked", "attended", "missed", "cancelled"]);
  });

  it("a session that is still to come cannot be marked as attended or missed", () => {
    expect(statusesFor({ scheduledDate: "2026-12-10" }, "2026-12-09").map(([key]) => key)).toEqual(["booked", "cancelled"]);
  });

  it("a refusal says which field is wrong", () => {
    const err = (data: any) => ({ response: { data } });
    expect(refusalText(err({ message: "Request validation failed", errors: [{ field: "reason", message: "A reason is required" }] }), "x")).toBe("A reason is required");
    expect(refusalText(err({ message: "The reflection is submitted and locked" }), "x")).toBe("The reflection is submitted and locked");
    expect(refusalText(new Error("network"), "Try again")).toBe("Try again");
  });
});
