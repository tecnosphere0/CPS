import { describe, expect, it } from "vitest";
import {
  CalendarShift, NO_FILTERS, UNASSIGNED, filterOptions, filterShifts, groupByClinician, groupByDay, hasFilters, isOwnClient, shiftsOnDays, statusWords, takesClinicianOff,
} from "./rotaCalendar";

const shift = (over: Partial<CalendarShift>): CalendarShift => ({
  id: "1", date: "2026-12-01", status: "working", booking_status: "confirmed", clinician_id: "anna", clinician_name: "Anna Bell",
  practice_id: "p1", client_id: "north", client_name: "North PCN", responsible_ops_manager: "olive", responsible_ops_manager_name: "Olive Shaw", ...over,
});

const shifts = [
  shift({ id: "1" }),
  shift({ id: "2", date: "2026-12-02", status: "sick", booking_status: "provisional" }),
  shift({ id: "3", clinician_id: "ben", clinician_name: "Ben Cole", booking_status: "provisional", client_id: "south", client_name: "South PCN", responsible_ops_manager: null, responsible_ops_manager_name: "Unassigned" }),
  shift({ id: "4", clinician_id: "ben", clinician_name: "Ben Cole", status: "cover", booking_status: "provisional" }),
  shift({ id: "5", clinician_id: "ben", clinician_name: "Ben Cole", date: "2026-12-03", status: "cancelled", booking_status: "provisional" }),
];
const ids = (list: CalendarShift[]) => list.map((s) => s.id);
const filtered = (over: Partial<typeof NO_FILTERS>) => ids(filterShifts(shifts, { ...NO_FILTERS, ...over }));

describe("filterShifts", () => {
  it("shows everything without a filter", () => {
    expect(filtered({})).toEqual(["1", "2", "3", "4", "5"]);
    expect(hasFilters(NO_FILTERS)).toBe(false);
  });

  it("filters by client, ops manager, clinician and status", () => {
    expect(filtered({ client: "south" })).toEqual(["3"]);
    expect(filtered({ opsManager: "olive" })).toEqual(["1", "2", "4", "5"]);
    expect(filtered({ opsManager: UNASSIGNED })).toEqual(["3"]);
    expect(filtered({ clinician: "anna" })).toEqual(["1", "2"]);
    expect(filtered({ status: "cancelled" })).toEqual(["5"]);
  });

  it("finds provisional and confirmed bookings, not leave or cancelled shifts", () => {
    expect(filtered({ status: "provisional" })).toEqual(["3", "4"]);
    expect(filtered({ status: "confirmed" })).toEqual(["1"]);
  });

  it("combines the filters with AND", () => {
    expect(filtered({ clinician: "ben", client: "north" })).toEqual(["4", "5"]);
    expect(filtered({ clinician: "anna", client: "south" })).toEqual([]);
  });
});

describe("filterOptions", () => {
  it("lists every value once, by name, with Unassigned last", () => {
    const options = filterOptions(shifts);
    expect(options.clients.map((o) => o.label)).toEqual(["North PCN", "South PCN"]);
    expect(options.clinicians).toEqual([{ value: "anna", label: "Anna Bell" }, { value: "ben", label: "Ben Cole" }]);
    expect(options.opsManagers).toEqual([{ value: "olive", label: "Olive Shaw" }, { value: UNASSIGNED, label: "Unassigned" }]);
  });
});

describe("grouping", () => {
  it("takes the days that are shown out of two months, each shift once", () => {
    const january = [shift({ id: "6", date: "2027-01-01" }), shift({ id: "7", date: "2027-01-20" })];
    expect(ids(shiftsOnDays([shifts, january, january], ["2026-12-03", "2027-01-01"]))).toEqual(["5", "6"]);
  });

  it("keeps two shifts of one clinician on one day", () => {
    expect(ids(groupByDay(shifts)["2026-12-01"])).toEqual(["1", "3", "4"]);
    const rows = groupByClinician(shifts);
    expect(rows.map((r) => [r.name, r.worked])).toEqual([["Anna Bell", 1], ["Ben Cole", 2]]);
    expect(ids(rows[1].days["2026-12-01"])).toEqual(["3", "4"]);
  });

  it("leaves out a clinician without a matching shift", () => {
    expect(groupByClinician(filterShifts(shifts, { ...NO_FILTERS, client: "south" })).map((r) => r.name)).toEqual(["Ben Cole"]);
  });
});

it("writes the status in words", () => {
  expect(shifts.map(statusWords)).toEqual(["Working, confirmed", "Sick", "Working, provisional", "Cover, provisional", "Cancelled"]);
});

it("an ops manager only changes shifts of their own clients", () => {
  expect(isOwnClient("ops_manager", "olive", shifts[0])).toBe(true);
  expect(isOwnClient("ops_manager", "peter", shifts[0])).toBe(false);
  expect(isOwnClient("ops_manager", "olive", shifts[2])).toBe(false);
  expect(isOwnClient("workforce", "peter", shifts[2])).toBe(true);
});

describe("the email of a cancelled shift", () => {
  const booked = { date: "2026-12-28", status: "working", clinician_id: "ann" };
  const today = "2026-12-26";

  it("is announced when the clinician is taken off an upcoming booking", () => {
    expect(takesClinicianOff(booked, { status: "gap", clinician_id: "ann" }, today)).toBe(true);
    expect(takesClinicianOff(booked, { status: "cancelled", clinician_id: "ann" }, today)).toBe(true);
    expect(takesClinicianOff(booked, { status: "working", clinician_id: "bob" }, today)).toBe(true);
  });

  it("is not sent for other changes, for a past shift or for leave", () => {
    expect(takesClinicianOff(booked, { status: "sick", clinician_id: "ann" }, today)).toBe(false);
    expect(takesClinicianOff({ ...booked, date: "2026-12-25" }, { status: "gap" }, today)).toBe(false);
    expect(takesClinicianOff({ ...booked, status: "annual_leave" }, { status: "cancelled", clinician_id: "ann" }, today)).toBe(false);
  });
});
