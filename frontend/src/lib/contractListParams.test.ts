import { describe, it, expect } from "vitest";
import { buildContractListParams } from "./contractListParams";

describe("buildContractListParams (Module 04 contract list filters)", () => {
  it("returns an empty object when no filters are set", () => {
    expect(buildContractListParams()).toEqual({});
    expect(buildContractListParams({})).toEqual({});
  });

  it("drops empty, whitespace-only, null and undefined values", () => {
    const out = buildContractListParams({
      search: "",
      client: "   ",
      clientType: undefined,
      type: null as any,
      status: "",
    });
    expect(out).toEqual({});
  });

  it("keeps every supported filter the server understands (CON 01/05/09, §7)", () => {
    const out = buildContractListParams({
      search: "pharmacist",
      client: "c1",
      clientType: "PCN",
      type: "ARRS",
      status: "active",
      renewalWithinDays: "90",
      ownerUserId: "u7",
    });
    expect(out).toEqual({
      search: "pharmacist",
      client: "c1",
      clientType: "PCN",
      type: "ARRS",
      status: "active",
      renewalWithinDays: "90",
      ownerUserId: "u7",
    });
  });

  it("trims surrounding whitespace on kept values", () => {
    expect(buildContractListParams({ search: "  acme  ", status: " active " })).toEqual({
      search: "acme",
      status: "active",
    });
  });

  it("coerces non-string values to trimmed strings", () => {
    expect(buildContractListParams({ renewalWithinDays: 60 as any })).toEqual({ renewalWithinDays: "60" });
  });

  it("does not leak unknown keys the server would reject", () => {
    const out = buildContractListParams({ search: "x", bogus: "nope" } as any);
    expect(out).toEqual({ search: "x" });
    expect(out).not.toHaveProperty("bogus");
  });
});
