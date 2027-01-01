import dotenv from "dotenv";
dotenv.config();
import { jest } from "@jest/globals";
import fs from "fs";
import path from "path";
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { query } from "../config/db.js";
import { setupTestDb } from "../scripts/setup-test-db.js";
import { versionOf } from "./helpers/reviewVersion.js";
import Clinician from "../models/Clinician.js";
import ClinicianComplianceDoc from "../models/ClinicianComplianceDoc.js";
import { evaluateCompliance, fromCertificates, isExpiring, percentageOf, statusOn, ukDay } from "../lib/clinicianCompliance.js";
import { complianceRejectedTemplate } from "../lib/emailTemplates.js";
import { emailServiceDelegate } from "../utils/sendEmail.js";
import { UPLOADS_DIR, storageService } from "../services/storageService.js";
import { COMPLIANCE_DOC_TYPES } from "../config/clinicianConfig.js";

/**
 * Module 06 / Step 3: catalogue, upload, review, percentage and pre-start checklist (CMP 01, 02, 04, 05, 06).
 * Test data only; no mail is sent.
 */
const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD required");

const V1 = "/api/v1/compliance";
const EMAILS: Record<string, string> = {
  super_admin: "superadmin", ops_manager: "ops", compliance_training: "training", workforce: "workforce", clinician: "clinician",
};
const ROLES = Object.keys(EMAILS);
const PDF = Buffer.from("%PDF-1.4 test");
const OLE = Buffer.from("d0cf11e0a1b11ae1", "hex");
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

describe("Module 06 / Step 3: upload, review, percentage and pre-start checklist", () => {
  const tok: Record<string, string> = {};
  const uid: Record<string, string> = {};
  let own = ""; // the clinician of the test login; ops_manager is their ops lead
  let mail: any;

  const as = (role: string, method: "get" | "post" | "put" | "patch" | "delete", url: string) =>
    request(app)[method](url).set("Authorization", `Bearer ${tok[role]}`).set("X-Forwarded-For", `10.1.0.${ROLES.indexOf(role) + 1}`);
  const docs = (clinician: string) => `${V1}/clinicians/${clinician}/documents`;
  const makeClinician = async (fields: any = {}) =>
    (await (Clinician as any).create({ fullName: "Review Clinician", clinicianType: "IP", opsLead: uid.ops_manager, status: "active", ...fields }))._id;
  const addDoc = (clinician: string, docName: string, fields: any = {}) =>
    (ClinicianComplianceDoc as any).create({ clinician, docName, status: "approved", expiryDate: day(300), ...fields });
  /** An upload as the screens send it. */
  const send = (role: string, clinician: string, docName: string, expiryDate?: string, docId = "new", file: [Buffer, string, string] = [PDF, "file.pdf", "application/pdf"]) => {
    const req = as(role, "patch", `${docs(clinician)}/${docId}`).field("docName", docName);
    if (expiryDate) req.field("expiryDate", expiryDate);
    return req.attach("file", file[0], { filename: file[1], contentType: file[2] });
  };
  const approve = async (clinician: string, docId: string, body: any = {}) =>
    as("compliance_training", "post", `${docs(clinician)}/${docId}/approve`).send({ version: await versionOf(docId), ...body });
  const reject = async (clinician: string, docId: string, reason: string, role = "compliance_training") =>
    as(role, "post", `${docs(clinician)}/${docId}/reject`).send({ version: await versionOf(docId), reason });
  const percentage = async (clinician: string) => (await as("workforce", "get", `${V1}/clinicians/${clinician}/percentage`)).body;
  const preStart = async (clinician: string) => (await as("workforce", "get", `/api/rota/checks/compliance?clinicianId=${clinician}`)).body.data;
  const record = (id: string) => (Clinician as any).findById(id).lean();
  const stored = (id: string) => (ClinicianComplianceDoc as any).findById(id).lean();
  const row = async (clinician: string, name: string, role = "compliance_training") =>
    (await as(role, "get", docs(clinician))).body.checklist.find((r: any) => r.name === name);
  const runExpiryJob = async () => {
    const res = await request(app).post("/api/clinicians/cron/compliance-expiry").set("Authorization", `Bearer ${process.env.CRON_SECRET}`);
    expect(res.status).toBe(200);
    return res.body;
  };
  const alertsFor = async (clinician: string) =>
    (await query(`SELECT data FROM app_records WHERE model = 'notification' AND data->>'type' = 'compliance_document_expired' AND data->>'clinicianId' = $1`, [clinician])).rows.map((r: any) => r.data);
  const catalogueEntry = async (name: string) =>
    (await as("super_admin", "get", `${V1}/catalogue`)).body.docs.find((d: any) => d.name === name);
  const editEntry = async (id: string, change: any) => {
    const res = await as("compliance_training", "put", `${V1}/catalogue/${id}`).send(change);
    expect(res.status).toBe(200);
    return res.body.doc;
  };

  /** The files these tests have stored; other test runs can use the same folder at the same time. */
  const storedFiles: string[] = [];
  const store = storageService.uploadBuffer.bind(storageService);
  jest.spyOn(storageService, "uploadBuffer").mockImplementation(async (...args: any[]) => {
    const result = await (store as any)(...args);
    storedFiles.push(result.storedPath);
    return result;
  });
  const cronSecret = process.env.CRON_SECRET;

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
    process.env.CRON_SECRET = "cps_test_cron_secret_32_characters_ok_123";
    await setupTestDb();
    app.set("trust proxy", 1);
    for (const [role, name] of Object.entries(EMAILS)) {
      const email = `${name}@coreprescribing.co.uk`;
      tok[role] = (await request(app).post("/api/auth/login").send({ email, password: testPassword })).body.token;
      expect(tok[role]).toBeTruthy();
      uid[role] = (await prisma.user.findFirst({ where: { email } }))!.id;
    }
    own = await makeClinician({ fullName: "Own Clinician", user: uid.clinician, email: "own.clinician@example.test" });
  });
  beforeEach(() => { mail = jest.spyOn(emailServiceDelegate, "sendComplianceRejectedEmail").mockImplementation(async () => {}); });
  afterEach(() => { mail.mockRestore(); });
  afterAll(async () => {
    if (cronSecret === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = cronSecret;
    for (const file of storedFiles) fs.rmSync(path.join(UPLOADS_DIR, file), { force: true });
    await prisma.$disconnect();
  });

  it("a clinician uploads, the reviewer approves: the percentage and the pre-start checklist change (CMP 02, 05, 06)", async () => {
    expect(await percentage(own)).toMatchObject({ percentage: 0, required: 10, valid: 0 }); // a new clinician
    const res = await send("clinician", own, "DBS", day(200));
    expect(res.status).toBe(200);
    expect(res.body.doc).toMatchObject({ status: "uploaded", expiryDate: day(200) });
    expect(await percentage(own)).toMatchObject({ percentage: 0, valid: 0 }); // an upload does not count
    expect((await preStart(own)).missing).toContain("DBS");

    const approved = await approve(own, res.body.doc._id, { expiryDate: day(190) }); // the reviewer corrects the date
    expect(approved.body.doc).toMatchObject({ status: "approved", expiryDate: day(190), approvedBy: uid.compliance_training });
    expect(await percentage(own)).toMatchObject({ percentage: 10, valid: 1 });
    expect((await record(own)).compliancePercentage).toBe(10);
    expect((await preStart(own)).missing).not.toContain("DBS");
    expect((await preStart(own)).passed).toBe(false);

    for (const docName of COMPLIANCE_DOC_TYPES.filter((n) => n !== "DBS")) await addDoc(own, docName);
    expect(await percentage(own)).toMatchObject({ percentage: 100, valid: 10, shortfalls: [] });
    expect(await preStart(own)).toMatchObject({ passed: true, missing: [] });

    // Expired later: it no longer counts.
    await (ClinicianComplianceDoc as any).findByIdAndUpdate(res.body.doc._id, { expiryDate: day(-2) });
    expect(await percentage(own)).toMatchObject({ percentage: 90, valid: 9, shortfalls: [{ document: "DBS", status: "expired", expiryDate: day(-2) }] });
    expect(await preStart(own)).toMatchObject({ passed: false, missing: ["DBS"] });
  });

  it("the expiry date: required where the catalogue says so and for GPhC, never kept where there is none", async () => {
    const c = own;
    const refused = await send("clinician", c, "DBS");
    expect([refused.status, refused.body.message]).toEqual([400, 'An expiry date is required for "DBS"']);
    expect((await send("clinician", c, "GPhC")).status).toBe(400);
    const needsDate = (await as("clinician", "get", docs(c))).body.checklist.filter((r: any) => r.dateRequired).map((r: any) => r.name).sort();
    expect(needsDate).toEqual(["DBS", "GPhC", "Indemnity", "Mandatory Training"]); // the forms ask for it
    expect((await send("clinician", c, "NDA", day(100))).body.doc.expiryDate).toBeNull();     // does not expire
    expect((await send("clinician", c, "Passport")).body.doc).toMatchObject({ status: "uploaded", expiryDate: null }); // not decided (pt22)
    expect((await send("clinician", c, "DBS", "31/12/2030")).status).toBe(400);

    const other = await makeClinician();
    const noDate = await addDoc(other, "DBS", { status: "uploaded", expiryDate: null });
    expect((await approve(other, noDate._id)).status).toBe(400);
    expect((await approve(other, noDate._id, { expiryDate: day(50) })).status).toBe(200);
    const missing = await addDoc(other, "NDA", { status: "missing", expiryDate: null });
    expect((await approve(other, missing._id)).status).toBe(409); // nothing to approve
  });

  describe("a rejection", () => {
    it("needs a reason, which the clinician sees and is emailed", async () => {
      const doc = (await send("clinician", own, "DBS", day(200))).body.doc;
      expect((await as("compliance_training", "post", `${docs(own)}/${doc._id}/reject`).send({ version: await versionOf(doc._id), reason: " " })).status).toBe(400);
      expect(mail).not.toHaveBeenCalled();
      const res = await reject(own, doc._id, "The photo is blurred");
      expect(res.body).toMatchObject({ emailSent: true, doc: { status: "rejected", rejectReason: "The photo is blurred" } });
      expect(mail).toHaveBeenCalledTimes(1);
      expect(mail.mock.calls[0][0]).toEqual({ name: "Own Clinician", email: "own.clinician@example.test", document: "DBS", reason: "The photo is blurred" });
      const seen = (await as("clinician", "get", docs(own))).body.docs.find((d: any) => d._id === doc._id);
      expect(seen).toMatchObject({ status: "rejected", rejectReason: "The photo is blurred" });
    });

    it("stands when the email cannot be sent, and says so", async () => {
      const c = await makeClinician({ email: "someone@example.test" });
      const doc = await addDoc(c, "DBS", { status: "uploaded" });
      mail.mockImplementation(async () => { throw new Error("mail server down"); });
      const res = await reject(c, doc._id, "Expired", "super_admin");
      expect(res.body.emailSent).toBe(false);
      expect((await stored(doc._id)).status).toBe("rejected");
    });

    it("the email has the document and the reason, as text and not as HTML", () => {
      const { subject, html, text } = complianceRejectedTemplate({ fullName: "A <b>", document: "DBS", reason: "<script>x</script> & more", portalUrl: "https://example.test/p" });
      expect(subject).toBe("Compliance document rejected: DBS");
      expect(html).toContain("&lt;script&gt;x&lt;/script&gt; &amp; more");
      expect(html).not.toContain("<script>");
      expect(text).toContain("<script>x</script> & more");
    });
  });

  it("an approved GPhC document sets the clinician's gphc_expiry, also when its date is corrected", async () => {
    const c = await makeClinician({ gphcExpiry: day(10) });
    const doc = (await send("super_admin", c, "gphc", day(300))).body.doc;
    expect(doc.docName).toBe("GPhC");
    expect((await record(c)).gphcExpiry).toBe(day(10)); // an upload changes nothing
    await approve(c, doc._id, { expiryDate: day(301) });
    expect((await record(c)).gphcExpiry).toBe(day(301));
    const [entry] = await prisma.auditLog.findMany({ where: { action: "UPDATE_GPHC_EXPIRY", entityId: c } as any }) as any[];
    expect(entry).toMatchObject({ before: { gphcExpiry: day(10) }, after: { gphcExpiry: day(301) } });

    await as("compliance_training", "patch", `${docs(c)}/${doc._id}`).send({ expiryDate: day(320) });
    expect(await stored(doc._id)).toMatchObject({ status: "approved", expiryDate: day(320) });
    expect((await record(c)).gphcExpiry).toBe(day(320));
    // Another document does not touch it.
    await approve(c, (await addDoc(c, "DBS", { status: "uploaded" }))._id);
    expect((await record(c)).gphcExpiry).toBe(day(320));
  });

  it("a clinician who changes the date of an approved document has it reviewed again", async () => {
    const doc = await addDoc(own, "Indemnity", { approvedBy: uid.super_admin, approvedAt: new Date().toISOString(), fileUrl: "http://localhost:5000/uploads/own-ind.pdf" });
    const res = await as("clinician", "patch", `${docs(own)}/${doc._id}`).send({ expiryDate: day(2000) });
    expect(res.body.doc.status).toBe("uploaded");
    expect(await stored(doc._id)).toMatchObject({ status: "uploaded", approvedBy: null, approvedAt: null });
  });

  it("a renewal does not take away the document that is still valid, and takes over once approved", async () => {
    const c = await makeClinician();
    const old = await addDoc(c, "DBS", { expiryDate: day(20), fileUrl: "http://localhost:5000/uploads/old-dbs.pdf", uploadedAt: new Date(Date.now() - 1000).toISOString() });
    expect(await row(c, "DBS")).toMatchObject({ status: "approved", expiring: true, renewal: null });
    const renewal = (await send("super_admin", c, "DBS", day(700), old._id)).body.doc;
    expect(await row(c, "DBS")).toMatchObject({ docId: old._id, status: "approved", renewal: { docId: renewal._id, status: "uploaded" } });
    expect((await percentage(c)).valid).toBe(1);
    await approve(c, renewal._id);
    expect(await row(c, "DBS")).toMatchObject({ docId: renewal._id, status: "approved", expiring: false, expiryDate: day(700), renewal: null });
    expect((await percentage(c)).valid).toBe(1);
    expect((await stored(old._id)).status).toBe("approved"); // kept
  });

  describe("files (section 10 pt15)", () => {
    const docx = Buffer.concat([Buffer.from("504b0304", "hex"), Buffer.from("....word/document.xml")]);
    const xlsx = Buffer.concat([Buffer.from("504b0304", "hex"), Buffer.from("....xl/workbook.xml")]);
    const png = Buffer.from("89504e470d0a1a0a0000", "hex");
    const jpg = Buffer.from("ffd8ffe000104a464946", "hex");
    const doc = Buffer.concat([OLE, Buffer.alloc(504), Buffer.from("WordDocument", "utf16le")]);
    const WORD = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

    it.each<[string, Buffer, string]>([
      ["a.pdf", PDF, "application/pdf"], ["a.jpg", jpg, "image/jpeg"], ["a.jpeg", jpg, "image/jpeg"],
      ["a.png", png, "image/png"], ["a.doc", doc, "application/msword"], ["a.DOCX", docx, WORD],
    ])("accepts %s", async (name, buffer, mime) => {
      const res = await send("clinician", own, "Passport", undefined, "new", [buffer, name, mime]);
      expect([res.status, res.body.doc?.fileName]).toEqual([200, name]);
    });

    it.each<[string, Buffer, string]>([
      ["a.xlsx", xlsx, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"], ["a.csv", Buffer.from("a,b"), "text/csv"],
      ["a.txt", Buffer.from("text"), "text/plain"], ["a.svg", Buffer.from("<svg/>"), "image/svg+xml"],
      ["png-as.pdf", png, "application/pdf"], ["sheet-as.docx", xlsx, WORD], ["excel-as.doc", OLE, "application/msword"],
      ["text-as.doc", Buffer.from("text"), "application/msword"],
    ])("refuses %s", async (name, buffer, mime) => {
      const count = storedFiles.length;
      const res = await send("clinician", own, "Passport", undefined, "new", [buffer, name, mime]);
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/pdf, jpg, jpeg, png, doc, docx/);
      expect(storedFiles.length).toBe(count);
    });

    it("25 MB is accepted and more is refused", async () => {
      const sized = (bytes: number) => Buffer.concat([PDF, Buffer.alloc(bytes - PDF.length, 32)]);
      const max = 25 * 1024 * 1024;
      expect((await send("clinician", own, "Passport", undefined, "new", [sized(max), "big.pdf", "application/pdf"])).status).toBe(200);
      const res = await send("clinician", own, "Passport", undefined, "new", [sized(max + 1), "bigger.pdf", "application/pdf"]);
      expect([res.status, res.body.message]).toEqual([400, "File too large. Maximum size is 25MB."]);
    });
  });

  it("Mandatory Training: valid only when all certificates are, and it expires with the earliest (CMP 04)", async () => {
    const c = await makeClinician({ email: "trainee@example.test" });
    const doc = (await as("super_admin", "patch", `${docs(c)}/new`).send({ docName: "Mandatory Training" })).body.doc;
    expect(doc.status).toBe("missing");
    const url = `${docs(c)}/${doc._id}/certificates`;
    const add = async (name: string, expiryDate: string) =>
      (await as("super_admin", "post", url).field("name", name).field("expiryDate", expiryDate).attach("file", PDF, { filename: "c.pdf", contentType: "application/pdf" })).body.certificate;
    const decide = async (certificate: any, what: "approve" | "reject", body: any = {}) =>
      as("compliance_training", "post", `${url}/${certificate._id}/${what}`).send({ version: await versionOf(doc._id, certificate._id), ...body });
    const state = async () => { const { status, expiryDate } = await stored(doc._id); return [status, expiryDate, (await percentage(c)).valid]; };

    const [fire, safeguarding] = [await add("Fire", day(200)), await add("Safeguarding", day(90))];
    expect(await state()).toEqual(["uploaded", null, 0]); // no date that was approved
    await decide(fire, "approve");
    expect(await state()).toEqual(["uploaded", day(200), 0]); // one of two
    expect((await approve(c, doc._id)).status).toBe(409);     // not past its certificates
    await decide(safeguarding, "approve", { expiryDate: day(100) });
    expect(await state()).toEqual(["approved", day(100), 1]);

    const third = await add("Moving and Handling", day(50));
    expect(await state()).toEqual(["uploaded", day(100), 0]);
    expect((await decide(third, "reject", { reason: "Not signed" })).body.emailSent).toBe(true);
    expect(mail.mock.calls[0][0]).toMatchObject({ email: "trainee@example.test", document: "Mandatory Training: Moving and Handling", reason: "Not signed" });
    expect(await state()).toEqual(["rejected", day(100), 0]);
    await as("super_admin", "delete", `${url}/${third._id}`);
    expect(await state()).toEqual(["approved", day(100), 1]);

    // One certificate expires: the entry does, and the ops manager and Compliance and Training are alerted.
    await query(`UPDATE compliance_certificates SET expiry_date = $2::date WHERE id = $1`, [fire._id, day(-3)]);
    await runExpiryJob();
    expect(await state()).toEqual(["expired", day(-3), 0]);
    expect(await alertsFor(c)).toHaveLength(2);
    // Its renewal, once approved, makes the entry valid again.
    const renewed = (await as("super_admin", "patch", `${url}/${fire._id}`).field("expiryDate", day(400)).attach("file", PDF, { filename: "c.pdf", contentType: "application/pdf" })).body.certificate;
    expect(renewed._id).not.toBe(fire._id);
    await decide(renewed, "approve");
    expect(await state()).toEqual(["approved", day(100), 1]);
  });

  it("an expired document no longer counts, bookings cannot be confirmed, and the event is raised once (CMP 06)", async () => {
    const c = await makeClinician({ fullName: "Expiring Clinician" });
    for (const docName of COMPLIANCE_DOC_TYPES) await addDoc(c, docName, docName === "DBS" ? { expiryDate: day(-2) } : {});
    // Before the job has run, the answer is right already.
    expect((await percentage(c)).percentage).toBe(90);
    expect(await preStart(c)).toMatchObject({ passed: false, missing: ["DBS"] });
    expect((await runExpiryJob()).alerts).toBeGreaterThanOrEqual(1);
    expect((await record(c)).compliancePercentage).toBe(90);
    await runExpiryJob();
    const alerts = await alertsFor(c);
    expect(alerts).toHaveLength(2);
    expect(alerts.find((a: any) => a.userId)).toMatchObject({ userId: uid.ops_manager, document: "DBS", expiryDate: day(-2) });
    expect(alerts.find((a: any) => a.roles).roles).toContain("compliance_training");
  });

  it("no alert for a document that was renewed in time", async () => {
    const c = await makeClinician();
    await addDoc(c, "DBS", { expiryDate: day(-2) });
    await addDoc(c, "DBS", { expiryDate: day(500) });
    await runExpiryJob();
    expect(await alertsFor(c)).toEqual([]);
    expect((await percentage(c)).valid).toBe(1);
  });

  describe("the catalogue decides (CMP 01)", () => {
    it("compliance_training sets who a document is for: the percentages and checklists follow", async () => {
      const [ip, tech] = [await makeClinician(), await makeClinician({ clinicianType: "Technician" })];
      const nmp = await catalogueEntry("CCG NMP");
      try {
        expect(await editEntry(nmp._id, { requiredFor: ["ip"], preStartRequired: false, category: "clinical" })).toMatchObject({ requiredFor: ["ip"], preStartRequired: false });
        for (const docName of COMPLIANCE_DOC_TYPES.filter((n) => n !== "CCG NMP")) { await addDoc(ip, docName); await addDoc(tech, docName); }
        expect(await percentage(ip)).toMatchObject({ percentage: 90, required: 10 });
        expect(await percentage(tech)).toMatchObject({ percentage: 100, required: 9 });
        expect(await row(tech, "CCG NMP")).toBeUndefined();
        expect(await preStart(ip)).toMatchObject({ passed: true }); // required, but not before the start
        // A change of type changes what is required.
        await as("super_admin", "put", `/api/clinicians/${tech}`).send({ clinicianType: "IP" });
        expect((await record(tech)).compliancePercentage).toBe(90);

        await editEntry(nmp._id, { requiredFor: [] });
        expect((await record(ip)).compliancePercentage).toBe(100); // stored again after a change to the catalogue
      } finally {
        await editEntry(nmp._id, { requiredFor: ["technician", "ip", "pharmacist"], preStartRequired: true });
      }
    });

    it("whether a document expires can be set, also back to not decided, and a rename keeps the documents", async () => {
      const passport = await catalogueEntry("Passport");
      try {
        expect((await editEntry(passport._id, { expirable: true })).expirable).toBe(true);
        expect((await send("clinician", own, "Passport")).status).toBe(400);
        expect((await editEntry(passport._id, { expirable: null })).expirable).toBeNull();
        expect((await send("clinician", own, "Passport")).status).toBe(200);
        await editEntry(passport._id, { name: "Passport or ID card" });
        const doc = (await send("clinician", own, "Passport")).body.doc;
        expect(doc).toMatchObject({ docName: "Passport or ID card", catalogueId: passport._id });
      } finally {
        await editEntry(passport._id, { name: "Passport", expirable: null });
      }
    });
  });

  it("every screen gives the same percentage, and only to those who may see it (CMP 05)", async () => {
    const c = await makeClinician({ fullName: "Same Everywhere" });
    for (const docName of ["DPA", "NDA", "Confidentiality"]) await addDoc(c, docName);
    await addDoc(c, "Passport", { status: "uploaded" });
    await addDoc(c, "DBS", { expiryDate: day(-5) });
    const inList = async (role: string, id = c) => (await as(role, "get", "/api/clinicians")).body.clinicians.find((x: any) => x._id === id);
    expect((await percentage(c)).percentage).toBe(30);
    expect((await as("super_admin", "get", docs(c))).body.percentage).toBe(30);
    expect((await as("super_admin", "get", `/api/clinicians/${c}`)).body.clinician.compliancePercentage).toBe(30);
    expect((await as("super_admin", "get", `${V1}/clinicians`)).body.clinicians.find((x: any) => x._id === c).percentage).toBe(30);
    expect(await inList("super_admin")).toMatchObject({ compliancePercentage: 30, complianceSummary: { percentage: 30, required: 10, valid: 3, missing: 7 } });

    // Another manager's clinician: ops_manager is not told their compliance.
    const theirs = await makeClinician({ opsLead: uid.super_admin, createdBy: uid.ops_manager });
    const seen = await inList("ops_manager", theirs);
    expect(seen).toMatchObject({ complianceSummary: null });
    expect(seen).not.toHaveProperty("compliancePercentage");
    expect((await as("ops_manager", "get", `/api/clinicians/${theirs}`)).body.clinician).not.toHaveProperty("compliancePercentage");
  });

  describe("the rules on their own", () => {
    const today = "2027-03-10";
    const entry = { _id: "e1", name: "DBS", aliases: [], active: true, requiredFor: ["ip"], category: "dbs" };
    const at = Date.parse(`${today}T12:00:00Z`);

    it("a document is valid on its expiry date and expired the day after, by the UK calendar", () => {
      expect(statusOn({ status: "approved", expiryDate: today }, today)).toBe("approved");
      expect(statusOn({ status: "approved", expiryDate: "2027-03-09" }, today)).toBe("expired");
      expect(statusOn({ status: "approved", expiryDate: null }, today)).toBe("approved");
      expect(ukDay(Date.parse("2027-07-01T23:30:00Z"))).toBe("2027-07-02"); // summer time
      expect(ukDay(Date.parse("2027-01-01T23:30:00Z"))).toBe("2027-01-01");
    });

    it("expiring: approved, from the first reminder day in the catalogue", () => {
      const expiring = (expiryDate: string | null, reminderDays = [30, 14, 7, 0], status = "approved") => isExpiring({ status, expiryDate }, { reminderDays }, today);
      const training = [60, 30, 7, 0];
      expect([expiring("2027-04-09"), expiring("2027-04-10"), expiring("2027-05-09", training), expiring("2027-05-10", training)]).toEqual([true, false, true, false]);
      expect([expiring("2027-03-09"), expiring(null), expiring("2027-03-20", undefined, "uploaded"), expiring("2027-03-11", [])]).toEqual([false, false, false, false]);
    });

    it("the percentage: 100 only when nothing is missing, and by clinician type", () => {
      expect([percentageOf(0, 10), percentageOf(8, 10), percentageOf(299, 300), percentageOf(3, 3), percentageOf(0, 0)]).toEqual([0, 80, 99, 100, 0]);
      const valid = [{ catalogueId: "e1", status: "approved", expiryDate: "2028-01-01" }];
      expect(evaluateCompliance("IP", [], [entry], at)).toMatchObject({ percentage: 0, required: 1 });
      expect(evaluateCompliance("IP", valid, [entry], at)).toMatchObject({ percentage: 100, valid: 1, complete: true });
      expect(evaluateCompliance("Technician", [], [entry], at)).toMatchObject({ percentage: 0, required: 0, complete: false }); // nothing required, so nothing checked
      expect(evaluateCompliance("", [], [entry], at)).toMatchObject({ percentage: 0, required: 1 }); // type not known: everything
    });

    it("certificates: the earliest date, the worst state, and the latest version of each name", () => {
      const cert = (name: string, status: string, expiryDate: string | null, uploadedAt = "1") => ({ name, status, expiryDate, uploadedAt });
      expect(fromCertificates([cert("A", "approved", "2028-01-01"), cert("B", "approved", "2027-06-01"), cert("C", "approved", null)], today)).toMatchObject({ status: "approved", expiryDate: "2027-06-01" });
      expect(fromCertificates([cert("A", "approved", "2028-01-01"), cert("B", "approved", "2027-03-09")], today).status).toBe("expired");
      expect(fromCertificates([cert("A", "expired", "2027-01-01", "1"), cert("a ", "approved", "2028-01-01", "2")], today)).toMatchObject({ status: "approved", expiryDate: "2028-01-01" });
      // A date that nobody approved is not the date of the training.
      expect(fromCertificates([cert("A", "approved", "2028-01-01"), cert("B", "uploaded", "2027-04-01")], today)).toMatchObject({ status: "uploaded", expiryDate: "2028-01-01" });
      expect(fromCertificates([cert("A", "rejected", "2027-04-01")], today)).toMatchObject({ status: "rejected", expiryDate: null });
    });
  });
});
