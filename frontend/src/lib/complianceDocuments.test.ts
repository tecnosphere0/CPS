import { describe, it, expect } from "vitest";
import { clinicianMayUpload, complianceSections, reviewedVersion, uploadProblem, waitingForReview, type ComplianceRow } from "./complianceDocuments";

const row = (over: Partial<ComplianceRow> = {}): ComplianceRow => ({ _id: "dbs", name: "DBS", status: "missing", ...over });

describe("the version a decision is about", () => {
  it("is that of the file the reviewer opened, also when a later one is on screen by now", () => {
    const waiting = waitingForReview(row({ status: "uploaded", docId: "d1", version: "new" }))!;
    expect(waiting).toMatchObject({ docId: "d1", version: "new" });
    expect(reviewedVersion({ d1: "old" }, waiting.docId, waiting.version)).toBe("old");
    expect(reviewedVersion({}, waiting.docId, waiting.version)).toBe("new");
  });
  it("is that of the renewal when a renewal waits", () => {
    expect(waitingForReview(row({ status: "approved", docId: "d1", version: "a", renewal: { docId: "d2", version: "b", status: "uploaded" } }))).toMatchObject({ docId: "d2", version: "b" });
  });
});

describe("complianceSections", () => {
  it("lists a document once: required first, then the groups, then the rest", () => {
    const sections = complianceSections(
      [row({ status: "approved", docId: "d1" }), row({ _id: "nda", name: "NDA" })],
      [{ _id: "g1", name: "PCN pack", docs: [row(), row({ _id: "cv", name: "CV" })] }, { _id: "g2", name: "Same again", docs: [row()] }],
      [{ _id: "d1", catalogueId: "dbs", docName: "DBS" }, { _id: "d0", catalogueId: "dbs", docName: "DBS" }, { _id: "d2", catalogueId: null, docName: "Reference", status: "uploaded" }],
    );
    expect(sections.map((s) => [s.name, s.docs.map((d) => d.name), s.approved])).toEqual([
      ["Required documents", ["DBS", "NDA"], 1], ["PCN pack", ["CV"], 0], ["Other documents", ["Reference"], 0],
    ]);
  });
});

describe("waitingForReview and clinicianMayUpload", () => {
  it("a renewal is what is reviewed while the earlier document still counts", () => {
    const renewal = { docId: "new", status: "uploaded", expiryDate: "2028-01-01" };
    expect(waitingForReview(row({ status: "approved", docId: "old", renewal }))?.docId).toBe("new");
    expect(waitingForReview(row({ status: "uploaded", docId: "d1" }))?.docId).toBe("d1");
    expect(waitingForReview(row({ status: "approved", docId: "old" }))).toBeNull();
    expect(waitingForReview(row({ status: "approved", docId: "old", renewal: { ...renewal, status: "rejected" } }))).toBeNull();
  });

  it("a clinician uploads when something is needed and nothing is under review", () => {
    for (const status of ["missing", "rejected", "expired"]) expect(clinicianMayUpload(row({ status }))).toBe(true);
    expect(clinicianMayUpload(row({ status: "uploaded", docId: "d1" }))).toBe(false);
    expect(clinicianMayUpload(row({ status: "approved" }))).toBe(false);
    expect(clinicianMayUpload(row({ status: "approved", expiring: true }))).toBe(true);
    expect(clinicianMayUpload(row({ status: "approved", expiring: true, renewal: { docId: "new", status: "uploaded" } }))).toBe(false);
    expect(clinicianMayUpload(row({ clinicianCanUpload: false }))).toBe(false);
  });
});

describe("uploadProblem", () => {
  const file = (name: string, size = 10) => Object.defineProperty(new File(["x"], name), "size", { value: size });
  it("allows the file types and size of the API, and asks for a date where one is needed", () => {
    for (const name of ["a.pdf", "a.JPG", "a.jpeg", "a.png", "a.doc", "a.docx"]) expect(uploadProblem(file(name), "", false)).toBeNull();
    for (const name of ["a.xlsx", "a.csv", "a.txt", "a.exe", "pdf-without-extension"]) expect(uploadProblem(file(name), "", false)).toMatch(/type/);
    expect(uploadProblem(file("a.pdf", 25 * 1024 * 1024), "", false)).toBeNull();
    expect(uploadProblem(file("a.pdf", 25 * 1024 * 1024 + 1), "", false)).toMatch(/25 MB/);
    expect(uploadProblem(file("a.pdf"), "", true)).toMatch(/expiry date/);
    expect(uploadProblem(file("a.pdf"), "2028-01-01", true)).toBeNull();
    expect(uploadProblem(null, "", false)).toMatch(/file/i);
  });
});
