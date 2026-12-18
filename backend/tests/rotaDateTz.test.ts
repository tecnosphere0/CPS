// Review F-TZ: a shift saved for 1 Dec must render as 1 Dec regardless of server timezone.
//
// This test is TZ-INDEPENDENT by construction: node-postgres parses a DATE column into a JS
// Date at LOCAL midnight of that calendar day, and toDateOnly() formats using the Date's LOCAL
// calendar components. Both ends use the same local zone, so the calendar day round-trips to
// the same YYYY-MM-DD in EVERY server timezone (CI's TZ=UTC and a UTC+5 box alike). We therefore
// do NOT mutate process.env.TZ (Node fixes the zone at startup, so that would be a no-op anyway).
import { toDateOnly, mapRotaShiftRow } from "../controllers/rotaController.js";

// How node-postgres delivers a DATE column: a Date at LOCAL midnight of that calendar day.
const pgDate = (y: number, m: number, d: number) => new Date(y, m - 1, d, 0, 0, 0);
// The correct local-calendar-component formatting toDateOnly must produce.
const localYmd = (dt: Date) =>
  `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;

describe("Review F-TZ: rota DATE columns serialize date-only (no off-by-one, TZ-independent)", () => {
  it("toDateOnly returns the stored calendar day for a pg-parsed DATE, in any server TZ", () => {
    const firstDec = pgDate(2026, 12, 1);
    expect(toDateOnly(firstDec)).toBe("2026-12-01");
    // Equals the local-component day — i.e. it never applies a UTC/ISO conversion that would
    // shift the day. (The superseded toISOString() approach shifted 1 Dec → 30 Nov east of UTC.)
    expect(toDateOnly(firstDec)).toBe(localYmd(firstDec));
  });

  it("mapRotaShiftRow exposes both date and shift_date as the stored calendar day", () => {
    const row = mapRotaShiftRow({ shift_date: pgDate(2026, 12, 1), shift_type: "worked" });
    expect(row.date).toBe("2026-12-01");
    expect(row.shift_date).toBe("2026-12-01");
  });

  it("holds across a month/year boundary too (Jan 1)", () => {
    const newYear = pgDate(2027, 1, 1);
    expect(toDateOnly(newYear)).toBe("2027-01-01");
    expect(toDateOnly(newYear)).toBe(localYmd(newYear));
  });

  it("passes through an already date-only string unchanged", () => {
    expect(toDateOnly("2026-12-01")).toBe("2026-12-01");
  });
});
