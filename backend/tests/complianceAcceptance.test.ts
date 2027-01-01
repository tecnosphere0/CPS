import dotenv from "dotenv";
dotenv.config();
import { jest } from "@jest/globals";
import { createHash } from "crypto";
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
import Shift from "../models/Shift.js";
import User from "../models/User.js";
import { COMPLIANCE_DOC_TYPES } from "../config/clinicianConfig.js";
import { ukDay } from "../lib/clinicianCompliance.js";
import { signFileLink } from "../lib/complianceFiles.js";
import { planImport, runImport } from "../lib/complianceImport.js";
import { sendClinicianReminders, sendManagementAlerts } from "../lib/complianceReminders.js";
import { runDocumentRetentionPurge } from "../services/documentRetentionService.js";
import { UPLOADS_DIR, storageService } from "../services/storageService.js";
import { emailServiceDelegate } from "../utils/sendEmail.js";
import { pdfText } from "./helpers/pdfText.js";

/**
 * Module 06 / Step 7: the acceptance table of section 8, one test for each row and in its order, through the API.
 * The details of each requirement are tested in the other compliance*.test.ts files. Test data only; no mail is sent.
 */
const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD required");

const V1 = "/api/v1/compliance";
const JOB = "/api/clinicians/cron/compliance-expiry";
const EMAILS: Record<string, string> = {
  super_admin: "superadmin", compliance_training: "training", ops_manager: "ops", workforce: "workforce", director: "director", finance: "finance", clinician: "clinician",
};
const ROLES = Object.keys(EMAILS);
const PDF = Buffer.from("%PDF-1.4 acceptance");
const NOW = Date.now();
const day = (offset: number) => new Date(Date.parse(ukDay(NOW)) + offset * 86_400_000).toISOString().slice(0, 10);
const at = (offset: number) => Date.parse(`${day(offset)}T12:00:00Z`);

describe("Module 06 / Step 7: section 8 acceptance", () => {
  const tok: Record<string, string> = {};
  const uid: Record<string, string> = {};
  const id: Record<string, string> = {}; // catalogue entries by name
  const env = { cron: process.env.CRON_SECRET, keys: process.env.EXTERNAL_API_KEYS };
  const storedFiles: string[] = [];
  let own = ""; // the clinician of the test login; ops_manager is their ops lead
  let otherOps = "";
  let rejected: any, reminder: any, alert: any, summary: any;
  let n = 0;

  const as = (role: string, method: "get" | "post" | "put" | "patch" | "delete", url: string) =>
    request(app)[method](url).set("Authorization", `Bearer ${tok[role]}`).set("X-Forwarded-For", `10.4.0.${ROLES.indexOf(role) + 1}`);
  const docs = (clinician: string) => `${V1}/clinicians/${clinician}/documents`;
  const person = async (fields: any = {}) => (await (Clinician as any).create({
    fullName: `Acceptance ${++n}`, clinicianType: "IP", status: "active", opsLead: uid.ops_manager, email: `accept.${n}@example.test`, ...fields }))._id as string;
  const addDoc = async (clinician: string, docName: string, fields: any = {}) => (await (ClinicianComplianceDoc as any).create({
    clinician, docName, status: "approved", expiryDate: day(300), uploadedAt: new Date(NOW - 86_400_000).toISOString(), fileUrl: "http://localhost:5000/uploads/x.pdf", fileName: "x.pdf", ...fields }))._id as string;
  const addAll = async (clinician: string, names = COMPLIANCE_DOC_TYPES) => { for (const name of names) await addDoc(clinician, name); };
  const send = (role: string, clinician: string, docName: string, expiryDate = day(200), file: [Buffer, string, string] = [PDF, "cert.pdf", "application/pdf"]) =>
    as(role, "patch", `${docs(clinician)}/new`).field("docName", docName).field("expiryDate", expiryDate).attach("file", file[0], { filename: file[1], contentType: file[2] });
  const decide = async (clinician: string, doc: string, what: "approve" | "reject", body: any = {}) =>
    as("compliance_training", "post", `${docs(clinician)}/${doc}/${what}`).send({ version: await versionOf(doc), ...body });
  const compliance = async (clinician: string) => (await as("workforce", "get", `${V1}/clinicians/${clinician}/percentage`)).body;
  const stored = (doc: string) => (ClinicianComplianceDoc as any).findById(doc).lean();
  const runJob = async () => {
    const res = await request(app).post(JOB).set("Authorization", `Bearer ${process.env.CRON_SECRET}`);
    expect(res.status).toBe(200);
    return res.body;
  };
  const messages = (spy: any, ...ids: string[]) => spy.mock.calls.map((c: any) => c[0]).filter((m: any) => ids.includes(m.documentId));
  const lastAudit = (action: string, entityId?: string) =>
    prisma.auditLog.findFirst({ where: { action, ...(entityId && { entityId }) }, orderBy: { createdAt: "desc" } }) as Promise<any>;
  const bytes = (req: any) => req.buffer(true).parse((r: any, done: any) => {
    const parts: Buffer[] = []; r.on("data", (p: Buffer) => parts.push(p)); r.on("end", () => done(null, Buffer.concat(parts)));
  });

  beforeAll(async () => {
    process.env.CRON_SECRET = "cps_test_cron_secret_32_characters_ok_123";
    await setupTestDb();
    app.set("trust proxy", 1);
    const store = storageService.uploadBuffer.bind(storageService);
    jest.spyOn(storageService, "uploadBuffer").mockImplementation(async (...args: any[]) => {
      const result = await (store as any)(...args);
      storedFiles.push(result.storedPath);
      return result;
    });
    for (const role of ROLES) {
      const email = `${EMAILS[role]}@coreprescribing.co.uk`;
      tok[role] = (await request(app).post("/api/auth/login").set("X-Forwarded-For", `10.4.0.${ROLES.indexOf(role) + 1}`).send({ email, password: testPassword })).body.token;
      expect(tok[role]).toBeTruthy();
      uid[role] = (await prisma.user.findFirst({ where: { email } }))!.id;
    }
    otherOps = (await (User as any).create({ fullName: "Other Ops", email: "accept.ops@example.test", role: "ops_manager", isActive: true }))._id;
    for (const row of (await query(`SELECT id, name FROM compliance_catalogue`)).rows) id[row.name] = row.id;
    own = await person({ fullName: "Own Clinician", user: uid.clinician });
  });
  beforeEach(() => {
    const quiet = (name: string) => jest.spyOn(emailServiceDelegate as any, name).mockImplementation(async () => {});
    [rejected, reminder, alert, summary] = ["Rejected", "Reminder", "Alert", "Summary"].map((kind) => quiet(`sendCompliance${kind}Email`));
  });
  afterEach(() => { for (const spy of [rejected, reminder, alert, summary]) spy.mockRestore(); });
  afterAll(async () => {
    if (env.cron === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = env.cron;
    if (env.keys === undefined) delete process.env.EXTERNAL_API_KEYS; else process.env.EXTERNAL_API_KEYS = env.keys;
    jest.restoreAllMocks();
    for (const file of storedFiles) fs.rmSync(path.join(UPLOADS_DIR, file), { force: true });
    await prisma.$disconnect();
  });

  it("row 1 (CMP 01): compliance_training adds a document to the catalogue, ops_manager is refused, with audit entries", async () => {
    const saved = await as("compliance_training", "post", `${V1}/catalogue`).send({ name: "Acceptance document" });
    expect(saved.status).toBe(201);
    expect(await lastAudit("CREATE_COMPLIANCE_DOCUMENT", saved.body.doc._id)).toMatchObject({ userId: uid.compliance_training, after: { name: "Acceptance document" } });
    await as("super_admin", "delete", `${V1}/catalogue/${saved.body.doc._id}`); // the other rows count the 10 documents
    expect((await as("ops_manager", "post", `${V1}/catalogue`).send({ name: "Refused document" })).status).toBe(403);
    expect((await query(`SELECT 1 FROM compliance_catalogue WHERE name = 'Refused document'`)).rows).toEqual([]);
    await new Promise((r) => setTimeout(r, 100)); // the role check logs without waiting
    expect((await lastAudit("ACCESS_DENIED")).userId).toBe(uid.ops_manager);
  });

  it("row 2 (CMP 01, CMP 05): Passport required only for IP does not count for a technician", async () => {
    const [ip, technician] = [await person(), await person({ clinicianType: "Technician" })];
    const all = COMPLIANCE_DOC_TYPES.filter((name) => name !== "Passport");
    await addAll(ip, all);
    await addAll(technician, all);
    expect((await compliance(technician)).percentage).toBe(90);
    const set = (requiredFor: string[]) => as("compliance_training", "put", `${V1}/catalogue/${id.Passport}`).send({ requiredFor });
    try {
      expect((await set(["ip"])).status).toBe(200);
      expect(await compliance(technician)).toMatchObject({ percentage: 100, required: 9 });
      expect(await compliance(ip)).toMatchObject({ percentage: 90, required: 10 });
    } finally { await set(["technician", "ip", "pharmacist"]); }
  });

  it("rows 3 and 4 (CMP 02, CMP 05): an upload does not count; approved with a corrected date it does", async () => {
    const before = (await compliance(own)).percentage;
    const doc = (await send("clinician", own, "DBS", day(200))).body.doc;
    expect(doc).toMatchObject({ status: "uploaded", expiryDate: day(200) });
    expect((await compliance(own)).percentage).toBe(before);
    expect((await decide(own, doc._id, "approve", { expiryDate: day(190) })).status).toBe(200);
    expect(await stored(doc._id)).toMatchObject({ status: "approved", expiryDate: day(190), approvedBy: uid.compliance_training });
    expect((await compliance(own)).percentage).toBe(before + 10);
  });

  it("row 5 (CMP 02): a rejection has a reason, which the clinician sees and is emailed; the percentage stays", async () => {
    const before = (await compliance(own)).percentage;
    const doc = (await send("clinician", own, "Indemnity")).body.doc;
    expect((await decide(own, doc._id, "reject", { reason: "Page 2 is missing" })).status).toBe(200);
    expect((await as("clinician", "get", docs(own))).body.docs.find((d: any) => d._id === doc._id)).toMatchObject({ status: "rejected", rejectReason: "Page 2 is missing" });
    expect(rejected.mock.calls.map((c: any) => c[0])).toEqual([expect.objectContaining({ document: "Indemnity", reason: "Page 2 is missing", email: expect.stringMatching(/^accept\./) })]);
    expect((await compliance(own)).percentage).toBe(before);
  });

  it("row 6 (CMP 02): an approved GPhC document sets gphc_expiry to the same date", async () => {
    const c = await person({ gphcExpiry: day(5) });
    const doc = (await send("super_admin", c, "GPhC", day(365))).body.doc;
    await decide(c, doc._id, "approve", { expiryDate: day(360) });
    expect((await stored(doc._id)).expiryDate).toBe(day(360));
    expect((await (Clinician as any).findById(c).lean()).gphcExpiry).toBe(day(360));
  });

  it("row 7 (CMP 02): an .exe file and a 30 MB file are refused with a clear error, and nothing is stored", async () => {
    const files = storedFiles.length;
    const exe = await send("clinician", own, "NDA", day(200), [Buffer.from("MZ\x00\x01"), "setup.exe", "application/x-msdownload"]);
    expect([exe.status, exe.body.message]).toEqual([400, expect.stringMatching(/Allowed types: pdf, jpg, jpeg, png, doc, docx/)]);
    const big = await send("clinician", own, "NDA", day(200), [Buffer.concat([PDF, Buffer.alloc(30 * 1024 * 1024, 32)]), "big.pdf", "application/pdf"]);
    expect([big.status, big.body.message]).toEqual([400, "File too large. Maximum size is 25MB."]);
    expect(storedFiles.length).toBe(files);
  });

  it("row 8 (CMP 03): five files, one corrected in the preview: five approved documents and one audit entry", async () => {
    const c = await person();
    const rows: any[] = ["DBS", "Indemnity", "NDA", "DPA", "Passport"].map((name, i) => ({ clinicianId: c, catalogueId: id[name], expiryDate: day(100 + i), fileName: `scan${i}.pdf` }));
    rows[0].expiryDate = null;
    const preview = () => as("compliance_training", "post", `${V1}/bulk-upload/preview`).send({ documents: rows });
    expect((await preview()).body).toMatchObject({ ready: false, rows: [{ problem: expect.stringContaining("expiry date") }, {}, {}, {}, {}] });
    rows[0].expiryDate = day(99);
    expect((await preview()).body.ready).toBe(true);
    const audits = async () => Number((await query(`SELECT count(*) AS n FROM audit_logs`)).rows[0].n);
    const before = await audits();
    const save = as("compliance_training", "post", `${V1}/bulk-upload`).field("documents", JSON.stringify(rows));
    for (const row of rows) save.attach("files", PDF, { filename: row.fileName, contentType: "application/pdf" });
    expect((await save).status).toBe(201);
    const saved = await (ClinicianComplianceDoc as any).find({ clinician: c }).lean();
    expect(saved.map((d: any) => d.status)).toEqual(Array(5).fill("approved"));
    expect(saved.find((d: any) => d.docName === "DBS").expiryDate).toBe(day(99));
    expect(await audits()).toBe(before + 1);
    expect((await lastAudit("BULK_UPLOAD_COMPLIANCE")).after).toMatchObject({ saved: 5 });
  });

  it("row 9 (CMP 04): Mandatory Training expires with its earliest certificate, and is invalid when either has expired", async () => {
    const c = await person();
    const doc = (await as("super_admin", "patch", `${docs(c)}/new`).send({ docName: "Mandatory Training" })).body.doc._id;
    const certificates: string[] = [];
    for (const [name, expiry] of [["Fire", day(200)], ["Safeguarding", day(90)]]) {
      const added = await as("super_admin", "post", `${docs(c)}/${doc}/certificates`).field("name", name).field("expiryDate", expiry).attach("file", PDF, { filename: "c.pdf", contentType: "application/pdf" });
      certificates.push(added.body.certificate._id);
      await as("compliance_training", "post", `${docs(c)}/${doc}/certificates/${added.body.certificate._id}/approve`).send({ version: await versionOf(doc, added.body.certificate._id) });
    }
    expect(await stored(doc)).toMatchObject({ status: "approved", expiryDate: day(90) });
    expect((await compliance(c)).valid).toBe(1);
    for (const [i, back] of [[0, day(200)], [1, day(90)]] as const) {
      await query(`UPDATE compliance_certificates SET status = 'approved', expiry_date = $2::date WHERE id = $1`, [certificates[i], day(-1)]);
      await runJob();
      expect((await stored(doc)).status).toBe("expired");
      expect((await compliance(c)).valid).toBe(0);
      await query(`UPDATE compliance_certificates SET status = 'approved', expiry_date = $2::date WHERE id = $1`, [certificates[i], back]);
    }
  });

  it("rows 10, 11 and 12 (CMP 05): a new clinician is at 0%; 8 of 10 is 80% with the two missing; an expired document counts as missing", async () => {
    const c = await person();
    expect((await compliance(c)).percentage).toBe(0);
    await addAll(c, COMPLIANCE_DOC_TYPES.slice(0, 8));
    const eight = await compliance(c);
    expect(eight).toMatchObject({ percentage: 80, valid: 8, required: 10 });
    expect(eight.shortfalls.map((s: any) => [s.document, s.status])).toEqual(COMPLIANCE_DOC_TYPES.slice(8).map((name) => [name, "missing"]));
    const first = (await (ClinicianComplianceDoc as any).find({ clinician: c }).lean())[0];
    await (ClinicianComplianceDoc as any).findByIdAndUpdate(first._id, { expiryDate: day(-1) });
    await runJob();
    expect((await stored(first._id)).status).toBe("expired");
    expect(await compliance(c)).toMatchObject({ percentage: 70, valid: 7 });
    expect((await (Clinician as any).findById(c).lean()).compliancePercentage).toBe(70);
  });

  /**
   * The part of Module 06: the checklist result that a confirmation reads, the existing shift, and the two alerts.
   * Refusing the confirmation is Module 05's (section 9): rotaBookingRules.test.ts there, ROT 06.
   */
  it("row 13 (CMP 06): a pre-start document expires: the checklist is no longer complete, the existing shift stays, both are alerted", async () => {
    const c = await person();
    await addAll(c);
    const checks = async () => [
      (await as("workforce", "get", `/api/rota/checks/compliance?clinicianId=${c}`)).body.data,
      (await as("workforce", "get", `${V1}/clinicians/${c}/pre-start`)).body,
    ];
    expect(await checks()).toEqual([expect.objectContaining({ passed: true, missing: [] }), expect.objectContaining({ complete: true, missing: [] })]);
    const booked: any = await (Shift as any).create({ clinician_id: c, practice_id: "accept-practice", date: day(6), start_time: "09:00", end_time: "17:00", hours: 8, status: "working", confirmation_received: true });
    const shift = async () => (await query(`SELECT * FROM shifts WHERE id = $1`, [booked.id])).rows[0];
    const before = await shift();
    expect(before.clinician_id).toBe(c);

    const dbs = (await (ClinicianComplianceDoc as any).find({ clinician: c }).lean()).find((d: any) => d.docName === "DBS")._id;
    await (ClinicianComplianceDoc as any).findByIdAndUpdate(dbs, { expiryDate: day(-1) });
    await runJob();
    expect(await checks()).toEqual([expect.objectContaining({ passed: false, missing: ["DBS"] }), expect.objectContaining({ complete: false, missing: ["DBS"] })]);
    expect(await shift()).toEqual(before);

    const opsEmail = (await (User as any).findById(uid.ops_manager).lean()).email;
    expect(messages(alert, dbs).map((m: any) => m.email)).toEqual([opsEmail]);
    const events = (await query(`SELECT data FROM app_records WHERE model = 'notification' AND data->>'documentId' = $1`, [dbs])).rows.map((r: any) => r.data);
    expect(events).toHaveLength(2);
    expect(events.map((e: any) => e.userId).filter(Boolean)).toEqual([uid.ops_manager]);
    expect(events.flatMap((e: any) => e.roles ?? [])).toContain("compliance_training");
  });

  it("rows 14 and 16 (CMP 07): one reminder each at 30, 14, 7 and 0 days, the expired one daily, and none twice on one day", async () => {
    const c = await person();
    const ids: string[] = [];
    for (const [i, left] of [30, 14, 7, 0, -3].entries()) ids.push(await addDoc(c, COMPLIANCE_DOC_TYPES[i], { expiryDate: day(left) }));
    await runJob();
    expect(messages(reminder, ...ids).map((m: any) => m.daysLeft).sort((a: number, b: number) => b - a)).toEqual([30, 14, 7, 0, -3]);
    const again = await runJob();
    expect(again.reminders.sent).toBe(0);
    expect(messages(reminder, ...ids)).toHaveLength(5);
    for (const later of [1, 2]) await sendClinicianReminders(at(later));
    expect(messages(reminder, ids[4]).map((m: any) => m.daysLeft)).toEqual([-3, -4, -5]);
    expect(messages(reminder, ids[0])).toHaveLength(1);
  });

  it("row 15 (CMP 07): Mandatory Training: one reminder at 60, 30 and 7 days", async () => {
    const doc = await addDoc(await person(), "Mandatory Training", { expiryDate: day(60) });
    for (let offset = 0; offset <= 59; offset++) await sendClinicianReminders(at(offset));
    expect(messages(reminder, doc).map((m: any) => m.daysLeft)).toEqual([60, 30, 7]);
  });

  it("row 17 (CMP 07): an inactive clinician gets no reminder", async () => {
    const doc = await addDoc(await person({ status: "inactive" }), "DBS", { expiryDate: day(7) });
    await runJob();
    expect(messages(reminder, doc)).toEqual([]);
  });

  it("row 18 (CMP 08): a management alert 28 days before, then weekly, then daily once expired, up to 5 weeks later", async () => {
    const doc = await addDoc(await person(), "DBS", { expiryDate: day(28) });
    for (let offset = 0; offset <= 35; offset++) await sendManagementAlerts(at(offset));
    expect(messages(alert, doc).map((m: any) => m.daysLeft)).toEqual([28, 21, 14, 7, 0, -1, -2, -3, -4, -5, -6, -7]);
  });

  it("row 19 (CMP 08): the clinician's own ops manager is alerted, another one is not, and the director gets no email", async () => {
    const doc = await addDoc(await person({ opsLead: otherOps }), "DBS", { expiryDate: day(-1) });
    await runJob();
    expect(messages(alert, doc).map((m: any) => m.email)).toEqual(["accept.ops@example.test"]);
    const director = (await (User as any).findById(uid.director).lean()).email;
    expect([rejected, reminder, alert, summary].flatMap((spy: any) => spy.mock.calls.map((m: any) => m[0].email))).not.toContain(director);
  });

  it("row 20 (CMP 09): the report by ops manager, and the CSV and PDF match the screen", async () => {
    const lead = (await (User as any).create({ fullName: "Report Ops", email: "accept.report@example.test", role: "ops_manager", isActive: true }))._id;
    const full = await person({ fullName: "Full Report", opsLead: lead });
    const part = await person({ fullName: "Part Report", opsLead: lead });
    await addAll(full);
    await addAll(part, COMPLIANCE_DOC_TYPES.slice(0, 8));
    const report = (await as("compliance_training", "get", `${V1}/report?opsManager=${lead}`)).body;
    expect(report).toMatchObject({ totalClinicians: 2, overallPercentage: 90, fullyCompliant: [{ fullName: "Full Report" }], notCompliant: [{ fullName: "Part Report", percentage: 80 }] });
    const missing = COMPLIANCE_DOC_TYPES.slice(8);
    expect(report.notCompliant[0].shortfalls.map((s: any) => s.document)).toEqual(missing);
    const file = async (format: string) => (await bytes(as("compliance_training", "get", `${V1}/report/export?format=${format}&opsManager=${lead}`))).body as Buffer;
    const csv = (await file("csv")).toString("utf8");
    const pdf = pdfText(await file("pdf"));
    expect(csv).toContain("Overall compliance,90%");
    expect(pdf).toContain("Overallcompliance:90%");
    expect(csv.split("\r\n").filter((line) => /,(Yes|No),/.test(line)).map((line) => line.split(",")[0]).sort()).toEqual(["Full Report", "Part Report"]);
    for (const name of missing) { expect(csv).toContain(`${name}: missing`); expect(pdf).toContain(`${name}:missing`.replace(/\s/g, "")); }
  });

  it("row 21 (CMP 09): documents at 3, 10 and 20 days and an expired one are each in their band", async () => {
    const lead = (await (User as any).create({ fullName: "Band Ops", email: "accept.bands@example.test", role: "ops_manager", isActive: true }))._id;
    const c = await person({ opsLead: lead });
    for (const [name, left] of [["DBS", 3], ["Indemnity", 10], ["Passport", 20], ["GPhC", -1]] as const) await addDoc(c, name, { expiryDate: day(left) });
    const { bands } = (await as("director", "get", `${V1}/expiry?opsManager=${lead}`)).body;
    expect(Object.fromEntries(bands.map((b: any) => [b.key, b.documents.map((d: any) => d.document)]))).toEqual({ expired: ["GPhC"], upTo7: ["DBS"], from8To14: ["Indemnity"], from15To30: ["Passport"] });
  });

  it("row 22 (CMP 10): a clinician is refused another clinician's documents", async () => {
    const other = await person();
    expect((await as("clinician", "get", docs(own))).status).toBe(200);
    expect((await as("clinician", "get", docs(other))).status).toBe(403);
    expect((await as("clinician", "get", `${V1}/clinicians/${other}/percentage`)).status).toBe(403);
  });

  it("row 23 (CMP 11): ops_manager, workforce and director see the status and expiry date; the file is refused", async () => {
    const doc = (await send("super_admin", own, "Passport", day(150))).body.doc._id;
    for (const role of ["ops_manager", "workforce", "director"]) {
      const seen = (await as(role, "get", docs(own))).body.docs.find((d: any) => d._id === doc);
      expect(seen).toMatchObject({ status: "uploaded", expiryDate: day(150) });
      expect(seen).not.toHaveProperty("fileName");
      expect((await as(role, "post", `${docs(own)}/${doc}/file-link`).send({})).status).toBe(403);
      expect((await as(role, "get", `${V1}/files/${signFileLink({ userId: uid[role], documentId: doc })}`)).status).toBe(403);
      expect((await as(role, "get", `/uploads/${(await stored(doc)).storagePath}`)).status).toBe(403);
    }
  });

  it("row 24 (CMP 11): compliance_training opens a file; user and time are logged; the link stops working", async () => {
    const doc = (await send("super_admin", own, "Confidentiality")).body.doc._id;
    const link = (await as("compliance_training", "post", `${docs(own)}/${doc}/file-link`).send({})).body;
    const from = Date.now();
    const open = () => bytes(as("compliance_training", "get", `/api${link.url}`));
    const opened = await open();
    expect(opened.status).toBe(200);
    expect(opened.body.equals(PDF)).toBe(true);
    const log = (await query(`SELECT user_id, accessed_at FROM compliance_file_access_log WHERE document_id = $1`, [doc])).rows;
    expect(log.map((l: any) => l.user_id)).toEqual([uid.compliance_training]);
    expect(Math.abs(new Date(log[0].accessed_at).getTime() - from)).toBeLessThan(10_000);
    // The same link, when its time has passed.
    const clock = jest.spyOn(Date, "now").mockReturnValue(from + (link.expiresInSeconds + 1) * 1000);
    try { expect((await as("compliance_training", "get", `/api${link.url}`)).status).toBeGreaterThanOrEqual(401); } finally { clock.mockRestore(); }
    expect((await query(`SELECT 1 FROM compliance_file_access_log WHERE document_id = $1`, [doc])).rows).toHaveLength(1);
  });

  it("row 25 (CMP 12): a tracker row with no file counts, is flagged, and is on the chase list", async () => {
    const c = await person({ fullName: "Tracker Import" });
    const plan = await planImport([{ where: "row 2", clinician: "Tracker Import", document: "DBS", expiry: day(200).split("-").reverse().join("/"), status: "Valid", email: "" }]);
    expect(plan.problems).toEqual([]);
    await runImport(plan);
    expect(await compliance(c)).toMatchObject({ percentage: 10, valid: 1 });
    expect((await as("compliance_training", "get", docs(c))).body.checklist.find((r: any) => r.name === "DBS")).toMatchObject({ status: "approved", noFileOnRecord: true, hasFile: false });
    expect((await as("compliance_training", "get", `${V1}/chase-list?search=Tracker%20Import`)).body.documents.map((d: any) => d.document)).toEqual(["DBS"]);
  });

  it("row 26 (CMP 13): only super_admin deletes; a document that expired under 7 years ago is kept", async () => {
    const c = await person();
    const [old, gone] = [await addDoc(c, "DBS", { status: "expired", expiryDate: day(-6 * 365) }), await addDoc(c, "NDA")];
    await runJob();
    await runDocumentRetentionPurge({ silent: true } as any); // the purge of client documents
    expect(await stored(old)).toMatchObject({ status: "expired", expiryDate: day(-6 * 365) });
    expect((await as("compliance_training", "delete", `${docs(c)}/${gone}`)).status).toBe(403);
    expect(await stored(gone)).toBeTruthy();
    expect((await as("super_admin", "delete", `${docs(c)}/${gone}`)).status).toBe(200);
    expect(await stored(gone)).toBeNull();
    expect((await lastAudit("DELETE_CLINICIAN_COMPLIANCE_DOC", gone)).before).toMatchObject({ docName: "NDA" });
  });

  it("row 27 (CMP 14): the external read gives the allowed fields only, and is refused without read:compliance", async () => {
    const account = (name: string, key: string, scopes: string[]) => ({ name, key_sha256: createHash("sha256").update(key).digest("hex"), scopes });
    process.env.EXTERNAL_API_KEYS = JSON.stringify([account("With", "accept-with", ["read:compliance"]), account("Without", "accept-without", ["read:rota"])]);
    const read = (key: string) => request(app).get("/api/v1/external/compliance").set("X-Forwarded-For", "10.4.0.50").set("Authorization", `Bearer ${key}`);
    const { clinicians } = (await read("accept-with")).body.data;
    expect(clinicians.length).toBeGreaterThan(0);
    for (const c of clinicians) {
      expect(Object.keys(c).sort()).toEqual(["clinician_name", "clinician_type", "compliance_percentage", "documents"]);
      for (const d of c.documents) expect(Object.keys(d).sort()).toEqual(["document_type", "expiry_date", "status"]);
    }
    expect((await read("accept-without")).status).toBe(403);
  });

  it("row 28 (Module 01 AUTH 06): finance is refused by the compliance API", async () => {
    const paths = ["catalogue", "groups", "clinicians", "filters", "expiry", "report", "report/export?format=csv", "review-queue", "chase-list", ...["documents", "percentage", "pre-start", "groups"].map((p) => `clinicians/${own}/${p}`)];
    for (const url of paths) expect([url, (await as("finance", "get", `${V1}/${url}`)).status]).toEqual([url, 403]);
  });
});
