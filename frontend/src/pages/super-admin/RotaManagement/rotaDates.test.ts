import { describe, expect, it } from "vitest";
import { addDays, addMonths, dayInMonth, formatDate, formatMoment, formatMonth, formatTimes, monthDays, monthWeeks, ukToday, weekDays } from "./rotaDates";

describe("rota dates", () => {
  it("takes the UK date as today", () => {
    expect(ukToday(new Date("2026-06-30T23:30:00Z"))).toBe("2026-07-01");
    expect(ukToday(new Date("2026-12-31T23:30:00Z"))).toBe("2026-12-31");
  });

  it("adds days over the change to summer time and over a year", () => {
    expect(addDays("2026-03-28", 2)).toBe("2026-03-30");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });

  it("adds months, up to the last day of a shorter month", () => {
    expect(addMonths("2026-11-30", 3)).toBe("2027-02-28");
    expect(addMonths("2026-12-26", 3)).toBe("2027-03-26");
  });

  it("gives the week from Monday to Sunday", () => {
    expect(weekDays("2026-12-27")).toEqual(["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27"]);
    expect(weekDays("2026-12-28")[0]).toBe("2026-12-28");
    expect(weekDays("2027-01-01")[0]).toBe("2026-12-28");
  });

  it("gives the days of a month and its weeks", () => {
    expect(monthDays("2028-02-15")).toHaveLength(29);
    const weeks = monthWeeks("2026-12-15");
    expect(weeks).toHaveLength(5);
    expect(weeks[0][0]).toBe("2026-11-30");
    expect(weeks[4][6]).toBe("2027-01-03");
    expect(monthWeeks("2027-02-10")).toHaveLength(4);
  });

  it("opens this month on today and any other month on the first", () => {
    expect(dayInMonth(12, 2026, "2026-12-26")).toBe("2026-12-26");
    expect(dayInMonth(1, 2027, "2026-12-26")).toBe("2027-01-01");
  });

  it("writes dates and times", () => {
    expect(formatDate("2026-12-04")).toMatch(/^Friday,? 4 December 2026$/);
    expect(formatMonth(3, 2027)).toBe("March 2027");
    expect(formatMoment("2026-07-01T08:05:00Z")).toBe("1 Jul 2026, 09:05");
    expect(formatTimes("09:00:00", "13:30:00")).toBe("09:00–13:30");
    expect(formatTimes(null, null)).toBe("All day");
  });
});
