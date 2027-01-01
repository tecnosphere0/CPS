import { describe, expect, it } from "vitest";
import type { CoverRequestRow, RotaGap } from "../../../hooks/useRota";
import {
  alertsFirst, clinicianFilters, clinicianTypeLabel, formatDay, formatHours, formatMoment, formatMonth, formatPercent, formatTimes,
  gapToChange, groupGapsByMonth, londonToday, monthsAround, periodParams, serverMessage, targetOfGap, targetOfRequest, timesProblem, withChosen,
} from "./coverHelpers";

const gap = (over: Partial<RotaGap>) => ({ id: "g", date: "2026-12-28", start_time: "09:00:00", end_time: "17:00:00", ...over }) as RotaGap;
const request = (over: Partial<CoverRequestRow>) =>
  ({ id: "r", gap_id: "gap-1", shift_id: null, date: "2026-12-28", start_time: "09:00", unfilled_alert: false, ...over }) as CoverRequestRow;

describe("dates, times and numbers", () => {
  it("keeps the day of the date", () => {
    expect(formatDay("2026-12-28")).toBe("Mon 28 Dec 2026");
    expect(formatMonth("2027-01")).toBe("January 2027");
  });

  it("shows a moment in UK time", () => {
    expect(formatMoment("2026-07-01T08:05:00Z")).toContain("09:05");
    expect(formatMoment("2026-12-01T08:05:00Z")).toContain("08:05");
  });

  it("shows times without seconds, and a gap without times as all day", () => {
    expect(formatTimes("09:00:00", "17:30")).toBe("09:00 to 17:30");
    expect(formatTimes(null, null)).toBe("All day");
  });

  it("writes hours and percentages", () => {
    expect(formatHours(1)).toBe("1 hour");
    expect(formatHours(7.5)).toBe("7.5 hours");
    expect(formatHours(0)).toBe("0 hours");
    expect(formatHours(null)).toBe("Hours not set");
    expect(formatPercent(80)).toBe("80%");
    expect(formatPercent(66.666)).toBe("66.7%");
  });

  it("takes the UK date just after midnight in summer", () => {
    expect(londonToday(new Date("2026-06-30T23:30:00Z"))).toBe("2026-07-01");
    expect(londonToday(new Date("2026-12-31T23:30:00Z"))).toBe("2026-12-31");
  });
});

describe("period of the dashboard", () => {
  it("lists months over the turn of the year", () => {
    expect(monthsAround("2026-12-26", 1, 2)).toEqual(["2026-11", "2026-12", "2027-01", "2027-02"]);
    expect(monthsAround("2027-01-05", 1, 0)).toEqual(["2026-12", "2027-01"]);
  });

  it("is a window or a calendar month", () => {
    expect(periodParams("6w")).toEqual({ window: "6w" });
    expect(periodParams("2027-01")).toEqual({ month: 1, year: 2027 });
  });
});

describe("gaps and cover requests", () => {
  it("groups the gaps by month, the earliest first", () => {
    const gaps = [
      gap({ id: "c", date: "2027-01-04" }),
      gap({ id: "b", date: "2026-12-28", start_time: "13:00" }),
      gap({ id: "a", date: "2026-12-28", start_time: "09:00" }),
    ];
    const months = [{ month: "2026-12", total: 2, hours: 12 }, { month: "2027-01", total: 1, hours: 8 }, { month: "2027-02", total: 0, hours: 0 }];
    const groups = groupGapsByMonth(gaps, months);
    expect(groups.map((g) => [g.month, g.total, g.gaps.map((x) => x.id)])).toEqual([["2026-12", 2, ["a", "b"]], ["2027-01", 1, ["c"]]]);
  });

  it("puts alerts first and does not change the list it is given", () => {
    const rows = [request({ id: "late", date: "2027-01-10" }), request({ id: "soon", date: "2026-12-29" }), request({ id: "alert", date: "2026-12-27", unfilled_alert: true })];
    expect(alertsFirst(rows).map((r) => r.id)).toEqual(["alert", "soon", "late"]);
    expect(rows[0].id).toBe("late");
  });

  it("books on the shift of a request, or on the gap without a shift", () => {
    expect(targetOfRequest(request({ shift_id: "shift-1" })).id).toBe("shift-1");
    expect(targetOfRequest(request({ shift_id: null })).id).toBe("gap-1");
    expect(targetOfGap(gap({ id: "x" })).id).toBe("x");
  });

  it("takes the experience needed along from the gap tracker", () => {
    const cover_request = { id: "r", status: "open", email_sent_at: null, experience_options: ["SystmOne"] };
    expect(targetOfGap(gap({ cover_request })).experience_options).toEqual(["SystmOne"]);
    expect(targetOfGap(gap({ cover_request: null })).experience_options).toEqual([]);
  });

  it("changes the shift of a gap, or the request of a gap that was raised by hand", () => {
    const cover_request = { id: "r", status: "open", email_sent_at: null, experience_options: [] };
    expect(gapToChange(gap({ can_edit: true, shift_id: "s", cover_request }))).toMatchObject({ shift_id: "s", request_id: "r" });
    expect(gapToChange(gap({ can_edit: true, shift_id: null, base_pattern_id: null, cover_request }))).toMatchObject({ shift_id: null, request_id: "r" });
    expect(gapToChange(gap({ can_edit: true, shift_id: null, base_pattern_id: "p", cover_request }))).toBeNull();
    expect(gapToChange(gap({ can_edit: false, shift_id: "s", cover_request }))).toBeNull();
    expect(gapToChange(request({ can_edit: true, shift_id: "s" }))).toMatchObject({ shift_id: "s", request_id: "r" });
  });
});

it("keeps the chosen ops manager in the list when this period has nothing for them", () => {
  const managers = [{ id: "a", name: "Ann" }];
  expect(withChosen(managers, "b", "Bob")).toEqual([{ id: "a", name: "Ann" }, { id: "b", name: "Bob" }]);
  for (const id of ["a", "", "unassigned"]) expect(withChosen(managers, id)).toBe(managers);
});

it("books cover for a part of the gap, with both times or none", () => {
  expect(timesProblem("10:00", "16:00")).toBeNull();
  expect(timesProblem("", "")).toBeNull();
  expect(timesProblem("10:00", "")).toMatch(/both times/);
  expect(timesProblem("16:00", "10:00")).toMatch(/after the start/);
});

describe("clinician search", () => {
  it("sends only the filters that are filled in", () => {
    expect(clinicianFilters({ available_only: false, system: "", type: "ip", workstream: "  SMR ", competency: "  " }))
      .toEqual({ available_only: false, type: "ip", workstream: "SMR" });
  });

  it("names the clinician type", () => {
    expect(clinicianTypeLabel("IP")).toBe("Independent prescriber");
    expect(clinicianTypeLabel("Nurse")).toBe("Nurse");
    expect(clinicianTypeLabel(null)).toBe("Type not recorded");
  });

  it("shows why the server refused", () => {
    expect(serverMessage({ response: { data: { message: "This gap already has cover" } } }, "Failed")).toBe("This gap already has cover");
    expect(serverMessage(new Error("Network Error"), "Failed")).toBe("Failed");
  });
});
