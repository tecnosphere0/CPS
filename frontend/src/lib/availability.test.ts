import { describe, it, expect } from "vitest";
import {
  blankAvailabilityForm,
  formFromAvailability,
  availabilityFromForm,
  hasInvalidRange,
  buildCoverSearchParams,
} from "./availability";

describe("availability form ↔ payload (CLN 11, §10 pt9 provisional ranges)", () => {
  it("a blank form produces empty days + ranges", () => {
    expect(availabilityFromForm(blankAvailabilityForm())).toEqual({ days: [], ranges: [] });
  });

  it("builds a per-day time range AND keeps the legacy days array", () => {
    const form = blankAvailabilityForm();
    form.Tuesday = { enabled: true, from: "09:00", to: "12:00" };
    expect(availabilityFromForm(form)).toEqual({
      days: ["Tuesday"],
      ranges: [{ day: "Tuesday", from: "09:00", to: "12:00" }],
    });
  });

  it("an enabled day with no times is a whole-day availability (days only, no range)", () => {
    const form = blankAvailabilityForm();
    form.Monday = { enabled: true, from: "", to: "" };
    expect(availabilityFromForm(form)).toEqual({ days: ["Monday"], ranges: [] });
  });

  it("round-trips a stored payload back into the editable form", () => {
    const stored = { days: ["Tuesday", "Friday"], ranges: [{ day: "Tuesday", from: "09:00", to: "12:00" }] };
    const form = formFromAvailability(stored);
    expect(form.Tuesday).toEqual({ enabled: true, from: "09:00", to: "12:00" });
    expect(form.Friday).toEqual({ enabled: true, from: "", to: "" });
    expect(form.Monday).toEqual({ enabled: false, from: "", to: "" });
  });

  it("hydrates from legacy days-only availability (no ranges present)", () => {
    const form = formFromAvailability({ days: ["wednesday"] });
    expect(form.Wednesday.enabled).toBe(true);
  });

  it("tolerates a missing/garbage availability value", () => {
    expect(formFromAvailability(undefined)).toEqual(blankAvailabilityForm());
    expect(formFromAvailability(null)).toEqual(blankAvailabilityForm());
    expect(formFromAvailability("nope" as any)).toEqual(blankAvailabilityForm());
  });

  it("flags an invalid range (from >= to) and passes a valid one", () => {
    const bad = blankAvailabilityForm();
    bad.Tuesday = { enabled: true, from: "12:00", to: "09:00" };
    expect(hasInvalidRange(bad)).toBe(true);

    const ok = blankAvailabilityForm();
    ok.Tuesday = { enabled: true, from: "09:00", to: "12:00" };
    expect(hasInvalidRange(ok)).toBe(false);
  });
});

describe("cover-search params (review #8 — day + from/to time window)", () => {
  it("drops empty filters and keeps the day + time window when supplied", () => {
    const params = buildCoverSearchParams({
      system: "EMIS", day: "Tuesday", from: "09:00", to: "12:00",
      type: "", cppe: "", workstream: "",
    });
    expect(params).toEqual({ system: "EMIS", day: "Tuesday", from: "09:00", to: "12:00" });
  });

  it("omits from/to when the user left them blank", () => {
    const params = buildCoverSearchParams({ day: "Tuesday", from: "", to: "" });
    expect(params).toEqual({ day: "Tuesday" });
    expect("from" in params).toBe(false);
    expect("to" in params).toBe(false);
  });
});
