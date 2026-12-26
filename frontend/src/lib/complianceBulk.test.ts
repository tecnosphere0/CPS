import { describe, it, expect } from "vitest";
import { addFiles, BULK_MAX_FILES, draftProblem, newDraft } from "./complianceBulk";

const file = (name: string, size = 10): File => ({ name, size }) as File;
const MB = 1024 * 1024;

describe("addFiles", () => {
  it("adds an empty row for each file, whatever the file is called", () => {
    const { drafts, refused } = addFiles([], [file("Jane Doe DBS 2027-03-31.pdf"), file("scan.JPG")]);
    expect(refused).toEqual([]);
    expect(drafts.map((d) => [d.clinicianId, d.catalogueId, d.expiryDate])).toEqual([["", "", ""], ["", "", ""]]);
    expect(new Set(drafts.map((d) => d.key)).size).toBe(2);
  });

  it("keeps the rows there are and names the files it cannot take", () => {
    const first = newDraft(file("a.pdf"), { clinicianId: "c1" });
    const { drafts, refused } = addFiles([first], [file("b.exe"), file("c.pdf", 25 * MB + 1), file("d.docx")]);
    expect(drafts[0]).toBe(first);
    expect(drafts.map((d) => d.file.name)).toEqual(["a.pdf", "d.docx"]);
    expect(refused).toEqual([expect.stringMatching(/^b\.exe: File type/), expect.stringMatching(/^c\.pdf: File too large/)]);
  });

  it("stops at the number of files and the total size of one upload", () => {
    const many = addFiles([], Array.from({ length: BULK_MAX_FILES + 1 }, (_, i) => file(`${i}.pdf`)));
    expect([many.drafts.length, many.refused.length]).toEqual([BULK_MAX_FILES, 1]);
    const large = addFiles([], Array.from({ length: 11 }, (_, i) => file(`${i}.pdf`, 25 * MB)));
    expect([large.drafts.length, large.refused.length]).toEqual([10, 1]);
  });
});

describe("draftProblem", () => {
  const dbs = { _id: "dbs", name: "DBS", expirable: true };
  it("asks for what the document needs", () => {
    const draft = newDraft(file("a.pdf"));
    expect(draftProblem(draft, undefined)).toMatch(/clinician/);
    expect(draftProblem({ ...draft, clinicianId: "c1" }, undefined)).toMatch(/document type/);
    expect(draftProblem({ ...draft, clinicianId: "c1" }, dbs)).toMatch(/expiry date/);
    expect(draftProblem({ ...draft, clinicianId: "c1", expiryDate: "2027-01-01" }, dbs)).toBeNull();
    expect(draftProblem({ ...draft, clinicianId: "c1" }, { _id: "nda", name: "NDA", expirable: false })).toBeNull();
    const training = { _id: "mt", name: "Mandatory Training", category: "training", expirable: null };
    expect(draftProblem({ ...draft, clinicianId: "c1" }, training)).toMatch(/certificate/);
    expect(draftProblem({ ...draft, clinicianId: "c1", certificateName: "Fire" }, training)).toBeNull();
  });
});
