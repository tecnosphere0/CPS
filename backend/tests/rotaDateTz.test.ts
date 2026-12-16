// Review F-TZ: a shift saved for 1 Dec must render as 1 Dec regardless of server timezone.
// Set a UTC+5 (no-DST) zone BEFORE importing anything so the Date arithmetic under test
// runs east of UTC, where the old toISOString() serialisation shifted the day backwards.
process.env.TZ = "Asia/Karachi";

import { toDateOnly, mapRotaShiftRow } from "../controllers/rotaController.js";

describe("Review F-TZ: rota DATE columns are date-only (no off-by-one under UTC+5)", () => {
  it("confirms the test runs under UTC+5 so the regression is meaningful", () => {
    // node-postgres parses a DATE as local midnight of that calendar day.
    const pgParsedFirstDec = new Date(2026, 11, 1, 0, 0, 0); // 1 Dec, local midnight
    // Under UTC+5 the superseded toISOString() approach yields the PREVIOUS day — this
    // assertion fails loudly if the environment is not actually east of UTC.
    expect(pgParsedFirstDec.toISOString().slice(0, 10)).toBe("2026-11-30");
  });

  it("toDateOnly keeps 1 Dec as 2026-12-01 (not 2026-11-30)", () => {
    const pgParsedFirstDec = new Date(2026, 11, 1, 0, 0, 0);
    expect(toDateOnly(pgParsedFirstDec)).toBe("2026-12-01");
  });

  it("mapRotaShiftRow exposes both date and shift_date as the stored calendar day", () => {
    const row = mapRotaShiftRow({ shift_date: new Date(2026, 11, 1, 0, 0, 0), shift_type: "worked" });
    expect(row.date).toBe("2026-12-01");
    expect(row.shift_date).toBe("2026-12-01");
  });

  it("passes through an already date-only string unchanged", () => {
    expect(toDateOnly("2026-12-01")).toBe("2026-12-01");
  });
});
