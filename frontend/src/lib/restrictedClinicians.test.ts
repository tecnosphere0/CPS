import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RestrictedRow } from "../pages/super-admin/client-managemnet/RestrictedCliniciansPanel";
import { restrictableClinicians, type RestrictedEntry } from "./restrictedClinicians";

/** The "Restricted" tab of a PCN and of a practice (CLN 12). */
const entry: RestrictedEntry = { _id: "c1", name: "Lena Login", email: "lena@example.test", role: "IP", reason: "Complaint", restrictedOn: "2026-12-01" };
const row = (change: Partial<RestrictedEntry> = {}) => renderToStaticMarkup(createElement(RestrictedRow, { entry: { ...entry, ...change }, onRemove: () => {} }));

describe("Restricted tab", () => {
  it("a row shows the clinician's name", () => {
    expect(row()).toContain("Lena Login");
    expect(row()).not.toContain("Unknown");
  });

  it("a row shows the reason and the date", () => {
    expect(row()).toContain("Reason: Complaint");
    expect(row()).toContain("Restricted on: 01 Dec 2026");
    expect(row({ reason: "", restrictedOn: null })).toContain("Restricted on: not recorded");
  });

  it("offers clinicians without a login, and not those who are on the list", () => {
    const clinicians = [
      { _id: "c1", fullName: "Lena Login", clinicianType: "IP", user: "u1" },
      { _id: "c2", fullName: "Noel Nologin", clinicianType: "Technician", user: null },
      { _id: "c3", fullName: "Uma User", clinicianType: "IP", user: { _id: "u3" } },
    ];
    expect(restrictableClinicians(clinicians, [entry])).toEqual([
      { id: "c2", name: "Noel Nologin", type: "Technician" }, { id: "c3", name: "Uma User", type: "IP" },
    ]);
  });
});
