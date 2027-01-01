import dotenv from "dotenv";
dotenv.config();
import { jest } from "@jest/globals";
import { execFile } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { query } from "../config/db.js";
import { setupTestDb } from "../scripts/setup-test-db.js";
import Clinician from "../models/Clinician.js";
import ClinicianComplianceDoc from "../models/ClinicianComplianceDoc.js";
import ComplianceCertificate from "../models/ComplianceCertificate.js";
import { planImport, readTracker, runImport, trackerDate, type TrackerRow } from "../lib/complianceImport.js";
import { storageService, UPLOADS_DIR } from "../services/storageService.js";
import { writeWorkbook } from "./helpers/workbook.js";

/**
 * Module 06 / Step 4: bulk upload (CMP 03), and the import of the trackers with the chase list (CMP 12).
 * Test data only: the names, dates and files are made up.
 */
const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD required");

const V1 = "/api/v1/compliance";
const EMAILS: Record<string, string> = { super_admin: "superadmin", compliance_training: "training", ops_manager: "ops", clinician: "clinician" };
const ROLES = Object.keys(EMAILS);
const PDF = Buffer.from("%PDF-1.4 test");
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const uk = (iso: string) => iso.split("-").reverse().join("/");

interface Row { clinicianId: string; catalogueId: string; expiryDate?: string | null; certificateName?: string; fileName: string; fileUrl?: string }

describe("Module 06 / Step 4: bulk upload, tracker import and chase list", () => {
  const tok: Record<string, string> = {};
  const uid: Record<string, string> = {};
  const id: Record<string, string> = {}; // catalogue entries by name
  const storedFiles: string[] = [];
  let upload: any;
  let people = 0;

  const as = (role: string, method: "get" | "post" | "patch", url: string) =>
    request(app)[method](url).set("Authorization", `Bearer ${tok[role]}`).set("X-Forwarded-For", `10.2.0.${ROLES.indexOf(role) + 1}`);
  const newClinician = async (fields: any = {}) => (await (Clinician as any).create({
    fullName: `Bulk Clinician ${++people}`, clinicianType: "IP", opsLead: uid.ops_manager, status: "active", ...fields })) as any;
  const docsOf = (clinician: string) => (ClinicianComplianceDoc as any).find({ clinician }).lean();
  const addDoc = (clinician: string, docName: string, fields: any = {}) =>
    (ClinicianComplianceDoc as any).create({ clinician, docName, status: "approved", expiryDate: day(300), fileUrl: "http://localhost:5000/uploads/old.pdf", ...fields });
  const preview = (documents: Row[], role = "compliance_training") => as(role, "post", `${V1}/bulk-upload/preview`).send({ documents });
  const save = (documents: Row[], files: Buffer[] = documents.map(() => PDF), role = "compliance_training") => {
    const req = as(role, "post", `${V1}/bulk-upload`).field("documents", JSON.stringify(documents));
    files.forEach((file, i) => req.attach("files", file, { filename: documents[i]?.fileName ?? "extra.pdf", contentType: "application/pdf" }));
    return req;
  };
  const audits = async () => Number((await query("SELECT count(*) AS n FROM audit_logs")).rows[0].n);
  const lastAudit = async (action: string) => (await prisma.auditLog.findFirst({ where: { action }, orderBy: { createdAt: "desc" } })) as any;
  const percentage = async (clinician: string) => (await as("compliance_training", "get", `${V1}/clinicians/${clinician}/percentage`)).body.percentage;
  const chased = async (search: string) =>
    (await as("compliance_training", "get", `${V1}/chase-list?search=${encodeURIComponent(search)}`)).body.documents;

  beforeAll(async () => {
    await setupTestDb();
    app.set("trust proxy", 1);
    const real = storageService.uploadBuffer.bind(storageService);
    upload = jest.spyOn(storageService, "uploadBuffer").mockImplementation(async (...args: any[]) => {
      const result = await (real as any)(...args);
      storedFiles.push(result.storedPath);
      return result;
    });
    for (const role of ROLES) {
      const res = await request(app).post("/api/auth/login").set("X-Forwarded-For", `10.2.0.${ROLES.indexOf(role) + 1}`)
        .send({ email: `${EMAILS[role]}@coreprescribing.co.uk`, password: testPassword });
      tok[role] = res.body.token;
      uid[role] = res.body.user._id ?? res.body.user.id;
    }
    for (const entry of (await as("super_admin", "get", `${V1}/catalogue`)).body.docs) id[entry.name] = entry._id;
  });
  afterAll(async () => {
    upload.mockRestore();
    for (const file of storedFiles) fs.rmSync(path.join(UPLOADS_DIR, file), { force: true });
    await prisma.$disconnect();
  });

  describe("bulk upload (CMP 03)", () => {
    it("five files are previewed, one is corrected, and five approved documents are saved with one audit entry", async () => {
      const [a, b] = [await newClinician(), await newClinician({ clinicianType: "Pharmacist" })];
      const rows: Row[] = [
        { clinicianId: a._id, catalogueId: id.DBS, expiryDate: null, fileName: "scan1.pdf" }, // the date is missing
        { clinicianId: a._id, catalogueId: id.Indemnity, expiryDate: day(200), fileName: "scan2.pdf" },
        { clinicianId: a._id, catalogueId: id.NDA, fileName: "scan3.pdf" },
        { clinicianId: b._id, catalogueId: id.DBS, expiryDate: day(100), fileName: "scan4.pdf" },
        { clinicianId: b._id, catalogueId: id.Passport, expiryDate: day(900), fileName: "scan5.pdf" },
      ];
      const auditsBefore = await audits();

      const first = await preview(rows);
      expect(first.status).toBe(200);
      expect(first.body.ready).toBe(false);
      expect(first.body.rows.map((r: any) => r.problem)).toEqual(['An expiry date is required for "DBS"', null, null, null, null]);
      expect(first.body.rows[3]).toMatchObject({ row: 4, clinicianName: b.fullName, document: "DBS", expiryDate: day(100), fileName: "scan4.pdf", status: "approved" });

      const refused = await save(rows);
      expect(refused.status).toBe(400);
      expect(refused.body.rows[0].problem).toMatch(/expiry date/);
      expect(await docsOf(a._id)).toEqual([]);
      expect(await docsOf(b._id)).toEqual([]);

      rows[0].expiryDate = day(400);
      expect((await preview(rows)).body.ready).toBe(true);
      const saved = await save(rows);
      expect(saved.status).toBe(201);
      expect(saved.body).toMatchObject({ saved: 5, clinicians: 2 });

      const docs = [...(await docsOf(a._id)), ...(await docsOf(b._id))];
      expect(docs.map((d: any) => [d.clinician, d.docName, d.expiryDate, d.fileName, d.status]).sort()).toEqual([
        [a._id, "DBS", day(400), "scan1.pdf", "approved"], [a._id, "Indemnity", day(200), "scan2.pdf", "approved"], [a._id, "NDA", null, "scan3.pdf", "approved"],
        [b._id, "DBS", day(100), "scan4.pdf", "approved"], [b._id, "Passport", day(900), "scan5.pdf", "approved"],
      ].sort());
      for (const doc of docs) expect(doc).toMatchObject({ approvedBy: uid.compliance_training, uploadedBy: uid.compliance_training, noFileOnRecord: false });
      expect(await percentage(a._id)).toBe(30);

      // The previews and the refused save changed nothing, so the upload is the only entry.
      expect(await audits()).toBe(auditsBefore + 1);
      const entry = await lastAudit("BULK_UPLOAD_COMPLIANCE");
      expect(entry.userId).toBe(uid.compliance_training);
      expect(entry.after).toMatchObject({ saved: 5, clinicians: 2 });
      expect(entry.after.documents).toHaveLength(5);
    });

    it("each file is stored for the row it was chosen for, whatever it is called", async () => {
      const [x, y] = [await newClinician({ fullName: "Name Xavier" }), await newClinician({ fullName: "Name Yvonne" })];
      // The names say the opposite of what was chosen.
      const res = await save([
        { clinicianId: x._id, catalogueId: id.NDA, fileName: "Name Yvonne DBS.pdf" }, { clinicianId: y._id, catalogueId: id.DPA, fileName: "Name Xavier NDA.pdf" },
      ], [Buffer.from("%PDF-1.4 first"), Buffer.from("%PDF-1.4 second")]);
      expect(res.status).toBe(201);
      const [[one], [two]] = [await docsOf(x._id), await docsOf(y._id)];
      expect([one.docName, two.docName]).toEqual(["NDA", "DPA"]);
      expect(String(await storageService.readFile(one.storagePath))).toBe("%PDF-1.4 first");
      expect(String(await storageService.readFile(two.storagePath))).toBe("%PDF-1.4 second");
    });

    it("the preview names each problem and says what a row does to what is on record", async () => {
      const c = await newClinician();
      await addDoc(c._id, "Indemnity", { expiryDate: day(20) });
      await addDoc(c._id, "Passport", { expiryDate: day(2000) });
      await addDoc(c._id, "DPA", { expiryDate: null, fileUrl: "", noFileOnRecord: true });
      const row = (catalogueId: string, over: Partial<Row> & { size?: number } = {}) => ({ clinicianId: c._id, catalogueId, expiryDate: day(300), fileName: "f.pdf", ...over });
      const { rows } = (await preview([
        row(id.Indemnity), row(id.Passport), row(id.DPA), row(id.DBS, { expiryDate: day(-3) }),
        row(id.NDA, { fileName: "nda.exe" }), row(id.Confidentiality, { size: 25 * 1024 * 1024 + 1 }), row(id["Mandatory Training"]),
        row(id.Indemnity), row(id.GPhC, { expiryDate: null }), row(c._id), row(id.DBS, { clinicianId: id.DBS }),
      ])).body;
      expect(rows.map((r: any) => r.problem)).toEqual([
        null, null, null, null, expect.stringMatching(/type not allowed/), expect.stringMatching(/too large/), expect.stringMatching(/name of the certificate/),
        "Row 1 is for the same clinician and document", expect.stringMatching(/expiry date is required/), expect.stringMatching(/catalogue/), expect.stringMatching(/clinician was not found/),
      ]);
      expect(rows[0].notes).toEqual([`Renews the document that is valid until ${uk(day(20))}`]);
      expect(rows[1].notes[0]).toMatch(/longer than this one/);
      expect(rows[2].notes[0]).toMatch(/no file on record/);
      expect(rows[3]).toMatchObject({ status: "expired", notes: [expect.stringMatching(/date has passed/)] });
    });

    it("a file that is not what its name says stops the whole upload", async () => {
      const c = await newClinician();
      const before = storedFiles.length;
      const res = await save([{ clinicianId: c._id, catalogueId: id.NDA, fileName: "a.pdf" }, { clinicianId: c._id, catalogueId: id.DPA, fileName: "b.pdf" }], [PDF, Buffer.from("MZ not a pdf")]);
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/Nothing was saved: 1 of 2/);
      expect(res.body.rows.map((r: any) => r.problem)).toEqual([null, expect.stringMatching(/not a valid/)]);
      expect(await docsOf(c._id)).toEqual([]);
      expect(storedFiles).toHaveLength(before);
    });

    it("needs a file for each document, and refuses other types, too many rows and dates that do not exist", async () => {
      const c = await newClinician();
      const row = { clinicianId: c._id, catalogueId: id.NDA, fileName: "a.pdf" };
      expect((await save([row], [])).body.message).toMatch(/needs its file/);
      expect((await save([row], [PDF, PDF])).body.message).toMatch(/needs its file/);
      expect((await save([{ ...row, fileName: "a.exe" }])).status).toBe(400);
      expect((await preview(Array(51).fill(row))).status).toBe(400);
      expect((await preview([{ ...row, expiryDate: "2027-02-31" }])).status).toBe(400);
      expect((await as("compliance_training", "post", `${V1}/bulk-upload`).field("documents", "not json").attach("files", PDF, "a.pdf")).status).toBe(400);
      expect(await docsOf(c._id)).toEqual([]);
    });

    it("training files become certificates under one document (CMP 04)", async () => {
      const c = await newClinician();
      const row = (certificateName: string, offset: number) => ({ clinicianId: c._id, catalogueId: id["Mandatory Training"], certificateName, expiryDate: day(offset), fileName: "t.pdf" });
      expect((await save([row("Fire safety", 300), row("Safeguarding", 90)])).status).toBe(201);
      const [doc, ...others] = await docsOf(c._id);
      expect(others).toEqual([]);
      expect(doc).toMatchObject({ docName: "Mandatory Training", status: "approved", expiryDate: day(90) });
      const certificates = await (ComplianceCertificate as any).find({ document: doc._id }).lean();
      expect(certificates.map((x: any) => [x.name, x.status]).sort()).toEqual([["Fire safety", "approved"], ["Safeguarding", "approved"]]);
    });

    it("a renewal is a record of its own, and an upload that waits for review stays", async () => {
      const c = await newClinician();
      const old = await addDoc(c._id, "Indemnity", { expiryDate: day(20) });
      const waiting = await addDoc(c._id, "DBS", { status: "uploaded" });
      expect((await save([
        { clinicianId: c._id, catalogueId: id.Indemnity, expiryDate: day(385), fileName: "new.pdf" }, { clinicianId: c._id, catalogueId: id.DBS, expiryDate: day(385), fileName: "dbs.pdf" },
      ])).status).toBe(201);
      const docs = await docsOf(c._id);
      expect(docs).toHaveLength(4);
      expect(docs.find((d: any) => d._id === old._id)).toMatchObject({ status: "approved", expiryDate: day(20) });
      expect(docs.find((d: any) => d._id === waiting._id).status).toBe("uploaded");
    });

    it("a GPhC document sets the clinician's gphc_expiry, inside the one audit entry", async () => {
      const c = await newClinician();
      const before = await audits();
      expect((await save([{ clinicianId: c._id, catalogueId: id.GPhC, expiryDate: day(250), fileName: "g.pdf" }])).status).toBe(201);
      expect((await (Clinician as any).findById(c._id).lean()).gphcExpiry).toBe(day(250));
      expect(await audits()).toBe(before + 1);
      expect((await lastAudit("BULK_UPLOAD_COMPLIANCE")).after.gphcExpiry).toEqual([{ clinicianId: c._id, before: null, after: day(250) }]);
    });

    it("when a write fails, what was written before it is taken back", async () => {
      const c = await newClinician();
      const chase = await addDoc(c._id, "DPA", { expiryDate: null, fileUrl: "", noFileOnRecord: true });
      const before = { audits: await audits(), files: storedFiles.length };
      const create = jest.spyOn(ClinicianComplianceDoc as any, "create").mockRejectedValueOnce(new Error("no connection") as never);
      const res = await save([{ clinicianId: c._id, catalogueId: id.DPA, fileName: "a.pdf" }, { clinicianId: c._id, catalogueId: id.NDA, fileName: "b.pdf" }]);
      create.mockRestore();
      expect(res.status).toBe(500);
      const docs = await docsOf(c._id);
      expect(docs).toHaveLength(1);
      expect(docs[0]).toMatchObject({ _id: chase._id, noFileOnRecord: true, fileUrl: "" });
      const written = storedFiles.slice(before.files);
      expect(written).toHaveLength(2);
      for (const file of written) expect(fs.existsSync(path.join(UPLOADS_DIR, file))).toBe(false);
      expect(await audits()).toBe(before.audits);
    });

    it("a file that is already in the store is checked for its content and used once", async () => {
      const [a, b] = [await newClinician(), await newClinician()];
      const good = await storageService.uploadBuffer(PDF, "x.pdf", "application/pdf", "compliance");
      const row = (clinician: any, fileUrl: string) => ({ clinicianId: clinician._id, catalogueId: id.NDA, fileName: "x.pdf", fileUrl });
      const send = (documents: Row[]) => as("compliance_training", "post", `${V1}/bulk-upload`).send({ documents });
      expect((await send([row(a, "https://evil.example.com/x.pdf")])).body.rows[0].problem).toMatch(/internally-stored/);
      expect((await send([row(a, good.fileUrl.replace(/[^/]+$/, "none.pdf"))])).body.rows[0].problem).toMatch(/not found/);
      expect((await send([row(a, good.fileUrl), row(b, good.fileUrl)])).body.rows[1].problem).toMatch(/another row/);
      expect((await send([row(a, good.fileUrl)])).status).toBe(201);
      expect((await docsOf(a._id))[0]).toMatchObject({ status: "approved", fileName: "x.pdf" });
    });
  });

  describe("tracker import and chase list (CMP 12)", () => {
    const row = (clinician: string, document: string, expiry: unknown, status = "Valid", email = ""): TrackerRow =>
      ({ where: `${clinician} ${document}`, clinician, document, expiry, status, email });
    const importRows = async (rows: TrackerRow[]) => { const plan = await planImport(rows); await runImport(plan); return plan; };

    it("a row with no file counts as compliant, is flagged, and is on the chase list until its file is attached", async () => {
      const c = await newClinician({ fullName: "Tracker Tessa" });
      const before = await audits();
      const plan = await importRows([row("tracker  tessa", "DBS", uk(day(200))), row("Tracker Tessa", "NDA", "", "Complete")]);
      expect(plan).toMatchObject({ problems: [], onRecord: [], notHeld: [] });
      expect(await percentage(c._id)).toBe(20);
      const docs = await docsOf(c._id);
      expect(docs).toHaveLength(2);
      for (const doc of docs) expect(doc).toMatchObject({ status: "approved", noFileOnRecord: true, fileUrl: "", uploadedBy: "import" });
      expect(await audits()).toBe(before + 1);
      expect((await lastAudit("IMPORT_COMPLIANCE_TRACKER")).after).toMatchObject({ saved: 2 });

      const list = await chased("tessa");
      expect(list.map((d: any) => [d.clinicianName, d.document, d.status, d.expiryDate])).toEqual([
        ["Tracker Tessa", "DBS", "approved", day(200)], ["Tracker Tessa", "NDA", "approved", null]]);
      const shown = (await as("compliance_training", "get", `${V1}/clinicians/${c._id}/documents`)).body.checklist.find((d: any) => d.name === "DBS");
      expect(shown).toMatchObject({ noFileOnRecord: true, hasFile: false });

      expect((await save([{ clinicianId: c._id, catalogueId: list[0].catalogueId, expiryDate: list[0].expiryDate, fileName: "dbs.pdf" }])).status).toBe(201);
      expect((await chased("tessa")).map((d: any) => d.document)).toEqual(["NDA"]);
      const attached = (await docsOf(c._id)).find((d: any) => d.docName === "DBS");
      expect(attached).toMatchObject({ _id: list[0].docId, status: "approved", noFileOnRecord: false, fileName: "dbs.pdf" });
      expect((await docsOf(c._id))).toHaveLength(2);
      expect(await percentage(c._id)).toBe(20);
    });

    it("a certificate for an imported training entry takes it off the chase list", async () => {
      const c = await newClinician({ fullName: "Tracker Trevor" });
      await importRows([row("Tracker Trevor", "Mandatory Training", uk(day(100)))]);
      expect(await chased("trevor")).toHaveLength(1);
      expect((await save([{ clinicianId: c._id, catalogueId: id["Mandatory Training"], certificateName: "Fire safety", expiryDate: day(100), fileName: "t.pdf" }])).status).toBe(201);
      expect(await chased("trevor")).toEqual([]);
      expect((await docsOf(c._id))[0]).toMatchObject({ status: "approved", expiryDate: day(100), noFileOnRecord: false });
    });

    it("a past date is imported as expired, and does not count", async () => {
      const c = await newClinician({ fullName: "Tracker Una" });
      await importRows([row("Tracker Una", "DBS", uk(day(-10))), row("Tracker Una", "Indemnity", uk(day(-5)), "Expired")]);
      expect((await docsOf(c._id)).map((d: any) => d.status)).toEqual(["expired", "expired"]);
      expect(await percentage(c._id)).toBe(0);
      expect((await chased("una")).map((d: any) => d.status)).toEqual(["expired", "expired"]);
    });

    it("what does not match is reported and not guessed", async () => {
      for (const email of ["one@example.test", "two@example.test"]) await newClinician({ fullName: "Tracker Twin", email });
      await newClinician({ fullName: "Tracker Vera" });
      const plan = await planImport([
        row("Tracker Nobody", "DBS", uk(day(10))), row("Tracker Twin", "DBS", uk(day(10))), row("Tracker Twin", "DBS", uk(day(10)), "Valid", "two@example.test"),
        row("Tracker Vera", "Driving licence", uk(day(10))), row("Tracker Vera", "DBS", "next spring"), row("Tracker Vera", "DBS", ""),
        row("Tracker Vera", "Indemnity", uk(day(10)), "Maybe"), row("Tracker Vera", "Indemnity", uk(day(10)), "Expired"), row("Tracker Vera", "Passport", "", "Missing"),
        row("Tracker Vera", "NDA", ""), row("Tracker Vera", "NDA", ""), row("Tracker Vera", "GPhC", uk(day(10))), row("Tracker Vera", "GPhC", uk(day(11))),
      ]);
      expect(plan.problems.map((p) => p.problem)).toEqual([
        'No clinician is called "Tracker Nobody"', 'More than one clinician is called "Tracker Twin"', '"Driving licence" is not in the document catalogue',
        '"next spring" is not a date', 'An expiry date is required for "DBS"', 'The status "Maybe" is not known', "The status is expired and the expiry date has not passed",
        '"GPhC" of Tracker Vera is in 2 rows that do not agree', '"GPhC" of Tracker Vera is in 2 rows that do not agree',
      ]);
      expect(plan.add.map((i) => [i.clinicianName, i.entry.name])).toEqual([["Tracker Twin", "DBS"], ["Tracker Vera", "NDA"]]);
      expect([plan.notHeld.length, plan.repeated.length]).toEqual([1, 1]);
    });

    it("can be run again, and leaves what is on record as it is", async () => {
      const c = await newClinician({ fullName: "Tracker Will" });
      const own = await addDoc(c._id, "DBS", { status: "uploaded", expiryDate: day(50) });
      const empty = await addDoc(c._id, "NDA", { status: "missing", expiryDate: null, fileUrl: "" });
      const rows = [row("Tracker Will", "DBS", uk(day(200))), row("Tracker Will", "NDA", "")];
      expect((await importRows(rows)).onRecord).toHaveLength(1);
      expect(await planImport(rows)).toMatchObject({ add: [], problems: [], onRecord: [expect.any(String), expect.any(String)] });
      const docs = await docsOf(c._id);
      expect(docs).toHaveLength(2);
      expect(docs.find((d: any) => d._id === own._id)).toMatchObject({ status: "uploaded", expiryDate: day(50), noFileOnRecord: false });
      expect(docs.find((d: any) => d._id === empty._id)).toMatchObject({ status: "approved", noFileOnRecord: true });
    });

    it("dates are read as the day that is written", () => {
      expect(trackerDate(new Date("2027-03-31T00:00:00Z"))).toBe("2027-03-31");
      expect(trackerDate("5/4/2027")).toBe("2027-04-05");
      expect(trackerDate("2027-04-05")).toBe("2027-04-05");
      expect([trackerDate(null), trackerDate(" "), trackerDate("N/A")]).toEqual([null, null, null]);
      for (const wrong of ["31/02/2027", "soon", 46000]) expect(() => trackerDate(wrong)).toThrow();
    });

    it("the script reads the workbook, writes nothing without --execute, and only to the database that is named", async () => {
      const c = await newClinician({ fullName: "Workbook Wendy" });
      const folder = fs.mkdtempSync(path.join(os.tmpdir(), "tracker-"));
      const file = path.join(folder, "tracker.xlsx");
      try {
        fs.writeFileSync(file, writeWorkbook({
          Tracker: [["Compliance tracker"], [], ["Clinician Name", "Document Type", "Expiry Date", "Status"],
            ["Workbook Wendy", "DBS", new Date(`${day(120)}T00:00:00Z`), "Valid"], ["Workbook Wendy", "NDA", null, "Approved"], [], ["Workbook Nobody", "NDA", null, "Approved"]],
          Notes: [["Anything else"]],
        }));
        const { rows, skipped } = await readTracker(file, "tracker.xlsx");
        expect(rows.map((r) => [r.where, r.clinician])).toEqual([
          ['tracker.xlsx, sheet "Tracker", row 4', "Workbook Wendy"], ['tracker.xlsx, sheet "Tracker", row 5', "Workbook Wendy"], ['tracker.xlsx, sheet "Tracker", row 7', "Workbook Nobody"]]);
        expect(skipped).toEqual(['tracker.xlsx, sheet "Notes"']);

        const run = (...args: string[]) => new Promise<{ code: number; out: string }>((resolve) => {
          execFile(process.execPath, ["--import", "tsx", "scripts/import-compliance-tracker.ts", file, ...args], { env: { ...process.env, NODE_ENV: "test" } },
            (err: any, stdout, stderr) => resolve({ code: err ? err.code : 0, out: stdout + stderr }));
        });
        const database = (await query("SELECT current_database() AS name")).rows[0].name;
        const [dry, wrong] = await Promise.all([run(), run("--execute", "--database=another")]);
        expect(dry).toMatchObject({ code: 0, out: expect.stringMatching(/to import, with no file on record: 2[\s\S]*row 7: No clinician is called "Workbook Nobody"/) });
        expect(wrong).toMatchObject({ code: 1, out: expect.stringContaining(`--database=${database}`) });
        expect(await docsOf(c._id)).toEqual([]);

        expect(await run("--execute", `--database=${database}`)).toMatchObject({ code: 0, out: expect.stringContaining("Imported: 2") });
        expect((await docsOf(c._id)).map((d: any) => [d.docName, d.expiryDate, d.noFileOnRecord]).sort()).toEqual([["DBS", day(120), true], ["NDA", null, true]]);
      } finally {
        fs.rmSync(folder, { recursive: true, force: true });
      }
    }, 60_000);
  });
});
