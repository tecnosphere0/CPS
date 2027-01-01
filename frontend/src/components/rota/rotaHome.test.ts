import { describe, it, expect } from "vitest";
import { isProvisional, notificationLabel, plural, shiftAlerts, shiftTimes, ukDateTime, ukToday } from "./rotaHome";

describe("UK dates", () => {
  it("today is the UK date, also around midnight in summer time", () => {
    expect(ukToday(new Date("2026-07-01T23:30:00Z"))).toBe("2026-07-02");
    expect(ukToday(new Date("2026-12-26T23:30:00Z"))).toBe("2026-12-26");
  });
  it("shows a moment in UK time, and nothing for a missing or broken one", () => {
    expect(ukDateTime("2026-07-01T23:30:00Z")).toMatch(/^2 July 2026.*00:30$/);
    expect(ukDateTime(undefined)).toBe("");
    expect(ukDateTime("soon")).toBe("");
  });
});

describe("notifications", () => {
  it("writes the type in words, also one it does not know", () => {
    expect(notificationLabel("restricted_booking_attempt")).toBe("Restricted booking attempt");
    expect(notificationLabel("shift_booked")).toBe("New shift");
    expect(notificationLabel("absence_alert")).toBe("Absence alert");
    expect(notificationLabel(undefined)).toBe("Notification");
  });
  it("keeps the unread shift alerts, newest first", () => {
    const rows = [
      { id: "old", type: "shift_booked", createdAt: "2026-12-01T09:00:00Z" },
      { id: "leave", type: "leave_approved", createdAt: "2026-12-03T09:00:00Z" },
      { id: "read", type: "shift_changed", read: true, createdAt: "2026-12-04T09:00:00Z" },
      { id: "new", type: "shift_cancelled", read: false, createdAt: "2026-12-02T09:00:00Z" },
    ];
    expect(shiftAlerts(rows).map((n) => n.id)).toEqual(["new", "old"]);
    expect(shiftAlerts(undefined)).toEqual([]);
  });
});

describe("own shifts", () => {
  it("marks work that is not confirmed as provisional, but not leave or a cancelled shift", () => {
    expect(isProvisional({ status: "working", booking_status: "provisional" })).toBe(true);
    expect(isProvisional({ shift_type: "cover", booking_status: "provisional" })).toBe(true);
    expect(isProvisional({ status: "working", booking_status: "confirmed" })).toBe(false);
    expect(isProvisional({ status: "annual_leave", booking_status: "provisional" })).toBe(false);
    expect(isProvisional({ status: "cancelled", booking_status: "provisional" })).toBe(false);
  });
  it("shows times without seconds, and all day without times", () => {
    expect(shiftTimes({ start_time: "09:00:00", end_time: "17:30" })).toBe("09:00 to 17:30");
    expect(shiftTimes({ start_time: null, end_time: null })).toBe("All day");
  });
});

it("counts in words", () => {
  expect(plural(1, "gap")).toBe("1 gap");
  expect(plural(0, "gap")).toBe("0 gaps");
});
