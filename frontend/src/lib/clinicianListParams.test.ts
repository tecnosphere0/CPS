import { describe, it, expect } from "vitest";
import { buildClinicianListParams } from "./clinicianListParams";

describe("buildClinicianListParams (CLN 01/04 list filters)", () => {
  it("passes status and minCompliance through to the query", () => {
    const p = buildClinicianListParams({ status: "onboarding", minCompliance: "75" });
    expect(p.status).toBe("onboarding");
    expect(p.minCompliance).toBe("75");
  });

  it("keeps the existing filters alongside the new ones", () => {
    const p = buildClinicianListParams({ search: "ali", type: "pharmacist", contract: "employed", restricted: "true", status: "active", minCompliance: "90" });
    expect(p).toEqual({ search: "ali", type: "pharmacist", contract: "employed", restricted: "true", status: "active", minCompliance: "90" });
  });

  it("drops empty / whitespace values so they are not sent", () => {
    const p = buildClinicianListParams({ status: "", minCompliance: "   ", type: "ip" });
    expect(p).toEqual({ type: "ip" });
    expect("status" in p).toBe(false);
    expect("minCompliance" in p).toBe(false);
  });
});
