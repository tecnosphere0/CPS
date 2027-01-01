import { describe, expect, it } from "vitest";
import { reminderDaysFrom, reminderDaysText } from "./CatalogueRules";

describe("the reminder days of a catalogue document", () => {
  it("are read from what is typed: each once, the first reminder first", () => {
    expect(reminderDaysFrom("7, 30,14 , 0, 30")).toEqual([30, 14, 7, 0]);
    expect(reminderDaysFrom("60,")).toEqual([60]);
    expect(reminderDaysFrom("  ")).toEqual([]);
  });
  it("are not guessed when something else is typed", () => {
    for (const text of ["30 14", "-7", "7.5", "366", "a week"]) expect(reminderDaysFrom(text)).toBeNull();
  });
  it("are shown as days before expiry", () => {
    expect(reminderDaysText([60, 30])).toBe("60, 30 days before expiry");
    expect(reminderDaysText([])).toBe("No reminders");
  });
});
