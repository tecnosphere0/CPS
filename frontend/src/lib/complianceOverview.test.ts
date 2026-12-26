import { describe, expect, it } from "vitest";
import { activeFilters, countChecklist, daysLeftText, filtersFrom, NO_FILTERS, rejectionOf, typeLabel } from "./complianceOverview";
import type { ComplianceRow } from "./complianceDocuments";

const row = (values: Partial<ComplianceRow>): ComplianceRow => ({ _id: "1", name: "DBS", status: "approved", ...values });

describe("compliance overview", () => {
  it("reads the filters from the address and sends only those that are set", () => {
    const filters = filtersFrom(new URLSearchParams("tab=expiry&document=d1&search=ann"));
    expect(filters).toEqual({ ...NO_FILTERS, document: "d1", search: "ann" });
    expect(activeFilters(filters)).toEqual({ document: "d1", search: "ann" });
  });

  it("says how long a document is still valid", () => {
    expect([-2, -1, 0, 1, 12].map(daysLeftText)).toEqual(["Expired 2 days ago", "Expired 1 day ago", "Expires today", "1 day left", "12 days left"]);
  });

  it("gives the rejection reason of a document or of its renewal, and not an old one", () => {
    expect(rejectionOf(row({ status: "rejected", rejectReason: "Blurred" }))).toBe("Blurred");
    expect(rejectionOf(row({ renewal: { docId: "2", status: "rejected", rejectReason: "Wrong year" } }))).toBe("Wrong year");
    expect(rejectionOf(row({ status: "rejected", rejectReason: "Blurred", renewal: { docId: "2", status: "uploaded" } }))).toBeNull();
    expect(rejectionOf(row({ rejectReason: "Old" }))).toBeNull();
  });

  it("counts the checklist, a renewal next to the document that still counts", () => {
    expect(countChecklist([
      row({}), row({ status: "missing" }), row({ status: "expired" }), row({ status: "uploaded" }), row({ status: "rejected" }),
      row({ renewal: { docId: "2", status: "rejected" } }), row({ status: "expired", renewal: { docId: "3", status: "uploaded" } }),
    ])).toEqual({ approved: 2, missing: 1, expired: 2, rejected: 2, underReview: 2 });
  });

  it("names the clinician types", () => {
    expect([typeLabel("ip"), typeLabel("Pharmacist"), typeLabel(null)]).toEqual(["IP", "Pharmacist", "—"]);
  });
});
