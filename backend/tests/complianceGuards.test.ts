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
import Clinician from "../models/Clinician.js";
import ClinicianComplianceDoc from "../models/ClinicianComplianceDoc.js";
import Shift from "../models/Shift.js";
import { COMPLIANCE_DOC_TYPES } from "../config/clinicianConfig.js";
import { assignCover, checkMandatoryCompliance, createBulkShifts } from "../controllers/rotaController.js";
import { sendClinicianReminders, sendWeeklySummaries } from "../lib/complianceReminders.js";
import { UPLOADS_DIR, storageService } from "../services/storageService.js";
import { emailServiceDelegate } from "../utils/sendEmail.js";
import { versionOf } from "./helpers/reviewVersion.js";

/**
 * Module 06: what must not happen. A decision about another file or made twice, a booking without the pre-start
 * documents, half a bulk upload, a reminder that is lost, and an upload or a view that the catalogue does not allow.
 * Test data only; no mail is sent.
 */
const V1 = "/api/v1/compliance";
const EMAILS: Record<string, string> = { super_admin: "superadmin", ops_manager: "ops", workforce: "workforce", compliance_training: "training", clinician: "clinician" };
const ROLES = Object.keys(EMAILS);
const PDF = Buffer.from("%PDF-1.4 guards");
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

describe("Module 06: guards", () => {
  const tok: Record<string, string> = {};
  const uid: Record<string, string> = {};
  const id: Record<string, string> = {}; // catalogue entries by name
  const storedFiles: string[] = [];
  let own = "";
  let n = 0;

  const as = (role: string, method: "get" | "post" | "put" | "patch" | "delete", url: string) =>
    request(app)[method](url).set("Authorization", `Bearer ${tok[role]}`).set("X-Forwarded-For", `10.6.0.${ROLES.indexOf(role) + 1}`);
  const docs = (clinician: string) => `${V1}/clinicians/${clinician}/documents`;
  const person = async (fields: any = {}) => (await (Clinician as any).create({
    fullName: `Guard ${++n}`, clinicianType: "IP", status: "active", opsLead: uid.ops_manager, email: `guard.${n}@example.test`, ...fields }))._id as string;
  const addDoc = async (clinician: string, docName: string, fields: any = {}) => (await (ClinicianComplianceDoc as any).create({
    clinician, docName, status: "approved", expiryDate: day(300), fileUrl: "http://localhost:5000/uploads/x.pdf", fileName: "x.pdf", uploadedAt: new Date(Date.now() - 86_400_000).toISOString(), ...fields }))._id as string;
  const stored = (doc: string) => (ClinicianComplianceDoc as any).findById(doc).lean();
  const upload = (role: string, clinician: string, docName: string, expiryDate: string | null = day(200), docId = "new") => {
    const req = as(role, "patch", `${docs(clinician)}/${docId}`).field("docName", docName);
    if (expiryDate) req.field("expiryDate", expiryDate);
    return req.attach("file", PDF, { filename: "cert.pdf", contentType: "application/pdf" });
  };
  const seen = async (role: string, clinician: string, name: string) => (await as(role, "get", docs(clinician))).body.checklist.find((r: any) => r.name === name);
  const setEntry = async (name: string, change: any) => expect((await as("compliance_training", "put", `${V1}/catalogue/${id[name]}`).send(change)).status).toBe(200);
  const audits = async (action: string, entityId?: string) => prisma.auditLog.findMany({ where: { action, ...(entityId && { entityId }) } }) as Promise<any[]>;

  beforeAll(async () => {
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
      tok[role] = (await request(app).post("/api/auth/login").set("X-Forwarded-For", `10.6.0.${ROLES.indexOf(role) + 1}`).send({ email, password: process.env.TEST_PASSWORD })).body.token;
      expect(tok[role]).toBeTruthy();
      uid[role] = (await prisma.user.findFirst({ where: { email } }))!.id;
    }
    for (const row of (await query(`SELECT id, name FROM compliance_catalogue`)).rows) id[row.name] = row.id;
    own = await person({ user: uid.clinician });
  });
  beforeEach(() => {
    for (const kind of ["Rejected", "Reminder", "Alert", "Summary"]) jest.spyOn(emailServiceDelegate as any, `sendCompliance${kind}Email`).mockImplementation(async () => {});
  });
  afterAll(async () => {
    jest.restoreAllMocks();
    for (const file of storedFiles) fs.rmSync(path.join(UPLOADS_DIR, file), { force: true });
    await prisma.$disconnect();
  });

  describe("a review decides on what the reviewer saw, once", () => {
    const decide = (clinician: string, doc: string, what: string, body: any) => as("compliance_training", "post", `${docs(clinician)}/${doc}/${what}`).send(body);

    it("the version on the screen is accepted; a decision with none, or after the file was replaced, is not", async () => {
      const c = await person();
      const doc = (await upload("super_admin", c, "DBS")).body.doc._id;
      const { version } = await seen("compliance_training", c, "DBS");
      expect(version).toBeTruthy();
      expect(await seen("workforce", c, "DBS")).not.toHaveProperty("version");
      expect((await decide(c, doc, "approve", {})).status).toBe(400);

      expect((await upload("super_admin", c, "DBS", day(200), doc)).body.doc._id).toBe(doc); // replaced while it waits
      for (const [what, body] of [["approve", {}], ["reject", { reason: "Blurred" }]] as const) {
        const late = await decide(c, doc, what, { version, ...body });
        expect([late.status, late.body.message]).toEqual([409, expect.stringContaining("changed after you opened it")]);
      }
      expect((await stored(doc)).status).toBe("uploaded");
      const now = await seen("compliance_training", c, "DBS");
      expect((await decide(c, doc, "approve", { version: now.version })).status).toBe(200);
    });

    it.each(["approved", "rejected", "expired"])("what is %s is not decided again", async (status) => {
      const c = await person();
      const doc = await addDoc(c, "DBS", { status });
      for (const [what, body] of [["approve", {}], ["reject", { reason: "Late" }]] as const) {
        expect((await decide(c, doc, what, { version: await versionOf(doc), ...body })).status).toBe(409);
      }
      expect((await stored(doc)).status).toBe(status);
    });

    it("of an approval and a rejection at the same time, one is made", async () => {
      const c = await person();
      const doc = await addDoc(c, "DBS", { status: "uploaded" });
      const version = await versionOf(doc);
      const answers = await Promise.all([decide(c, doc, "approve", { version }), decide(c, doc, "reject", { version, reason: "No" })]);
      expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
      expect([...await audits("APPROVE_CLINICIAN_COMPLIANCE_DOC", doc), ...await audits("REJECT_CLINICIAN_COMPLIANCE_DOC", doc)]).toHaveLength(1);
    });

    it("the same for a certificate", async () => {
      const c = await person();
      const doc = (await as("super_admin", "patch", `${docs(c)}/new`).send({ docName: "Mandatory Training" })).body.doc._id;
      const url = `${docs(c)}/${doc}/certificates`;
      const noDate = await as("super_admin", "post", url).field("name", "Fire").attach("file", PDF, { filename: "c.pdf", contentType: "application/pdf" });
      expect([noDate.status, noDate.body.message]).toEqual([400, 'An expiry date is required for "Mandatory Training"']);
      await as("super_admin", "post", url).field("name", "Fire").field("expiryDate", day(90)).attach("file", PDF, { filename: "c.pdf", contentType: "application/pdf" });
      const [shown] = (await as("compliance_training", "get", url)).body.certificates;
      const approve = (version: string) => as("compliance_training", "post", `${url}/${shown._id}/approve`).send({ version });
      expect((await approve("something else")).status).toBe(409);
      expect((await approve(shown.version)).status).toBe(200);
      expect((await approve(await versionOf(doc, shown._id))).status).toBe(409);
      expect(await stored(doc)).toMatchObject({ status: "approved", expiryDate: day(90) });
    });
  });

  describe("no booking without the pre-start documents (CMP 06)", () => {
    const practice = "guards-practice";
    const shift = (clinician: string, fields: any = {}) => ({ clinician_id: clinician, practice_id: practice, date: day(20), start_time: "09:00", end_time: "17:00", status: "working", ...fields });
    const booked = async (clinician: string) => Number((await query(
      `SELECT (SELECT count(*) FROM shifts WHERE clinician_id::text = $1) + (SELECT count(*) FROM rota_shifts WHERE clinician_id::text = $1) AS n`, [clinician])).rows[0].n);
    /** The request checks of these two routes drop the fields their controllers need, until Module 05 replaces them; so the controllers are called. */
    const call = async (controller: any, role: string, body: any) => {
      const res: any = { locals: {}, status(code: number) { this.code = code; return this; }, json(answer: any) { this.body = answer; return this; } };
      await controller({ method: "POST", originalUrl: "/api/rota", headers: {}, query: {}, params: {}, body, user: { _id: uid[role], id: uid[role], role } }, res, (err: any) => { throw err; });
      return { status: res.code ?? 200, body: res.body };
    };
    const ready = async () => { const c = await person(); for (const name of COMPLIANCE_DOC_TYPES) await addDoc(c, name); return c; };

    it.each(["super_admin", "ops_manager", "workforce"])("%s cannot book one, in any way", async (role) => {
      const c = await person();
      for (const name of COMPLIANCE_DOC_TYPES.filter((name) => name !== "DBS")) await addDoc(c, name);
      await addDoc(c, "DBS", { expiryDate: day(-1) });
      const gap: any = await (Shift as any).create({ practice_id: practice, date: day(21), start_time: "09:00", end_time: "17:00", hours: 8, status: "gap" });
      const overridden = { compliance_override_by: uid[role], compliance_override_reason: "Urgent", compliance_checked: true };
      const attempts = [
        await as(role, "post", "/api/rota/shift").send(shift(c, overridden)),
        await call(createBulkShifts, role, { clinician_id: c, practice_id: practice, date_from: day(20), date_to: day(27), status: "working" }),
        await call(assignCover, role, { gapId: gap.id, clinicianId: c, service_code: "PCN", ...overridden }),
        await as(role, "patch", `/api/rota/shift/${gap.id}`).send({ clinician_id: c, status: "working" }),
      ];
      // A role that may not use one of these at all gets 403; nobody gets through.
      expect(attempts.filter((a) => a.status !== 403).map((a) => [a.status, a.body.message])).toEqual(
        attempts.filter((a) => a.status !== 403).map(() => [409, "This clinician cannot be booked. Missing pre-start documents: DBS"]));
      expect(attempts.some((a) => a.status === 409)).toBe(true);
      expect(await booked(c)).toBe(0);
      expect((await audits("ROTA_BOOKING_BLOCKED_COMPLIANCE")).some((a) => a.userId === uid[role])).toBe(true);
    });

    it("with all documents the booking is made, and leave needs none", async () => {
      const c = await ready();
      expect((await as("super_admin", "post", "/api/rota/shift").send(shift(c))).status).toBe(201);
      expect(await booked(c)).toBeGreaterThan(0);
      const without = await person();
      expect((await as("super_admin", "post", "/api/rota/shift").send(shift(without, { status: "annual_leave" }))).status).toBe(201);
    });

    it("the monthly rota leaves them out and says so", async () => {
      const [yes, no] = [await ready(), await person()];
      for (const c of [yes, no]) await query(
        `INSERT INTO base_patterns (clinician_id, surgery_id, day_of_week, start_time, end_time, expected_hours, is_active, effective_from) VALUES ($1, gen_random_uuid(), 3, '09:00', '17:00', 8, true, '2027-01-01')`, [c]);
      const res = await as("super_admin", "post", "/api/rota/generate").send({ month: 6, year: 2027 });
      expect(res.status).toBe(201);
      expect(res.body.data.notCompliant).toEqual([{ clinicianId: no, missing: expect.arrayContaining(["DBS"]) }]);
      expect(await booked(no)).toBe(0);
      expect(await booked(yes)).toBe(5); // the Wednesdays of June 2027
    });

    it("when the catalogue asks for nothing before the start, nothing was checked: the booking is refused", async () => {
      const c = await ready();
      await query(`UPDATE compliance_catalogue SET pre_start_required = false`);
      try {
        expect((await checkMandatoryCompliance(c)).passed).toBe(false);
        expect((await as("super_admin", "post", "/api/rota/shift").send(shift(c))).status).toBe(409);
      } finally { await query(`UPDATE compliance_catalogue SET pre_start_required = true`); }
      expect((await checkMandatoryCompliance(c)).passed).toBe(true);
    });
  });

  describe("a bulk upload is saved as a whole (CMP 03)", () => {
    const save = (rows: any[]) => {
      const req = as("compliance_training", "post", `${V1}/bulk-upload`).field("documents", JSON.stringify(rows));
      rows.forEach(() => req.attach("files", PDF, { filename: "bulk.pdf", contentType: "application/pdf" }));
      return req;
    };
    /** Makes the database refuse one kind of write, as a failure at that point would. */
    const failing = async (table: string, when: string, run: () => Promise<void>) => {
      await query(`CREATE FUNCTION guards_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'guards: write refused'; END $$`);
      await query(`CREATE TRIGGER guards_fail BEFORE INSERT OR UPDATE ON ${table} FOR EACH ROW WHEN (${when}) EXECUTE FUNCTION guards_fail()`);
      try { await run(); } finally { await query(`DROP FUNCTION guards_fail() CASCADE`); }
    };

    it.each<[string, string, string]>([
      ["its audit entry", "audit_logs", "NEW.action = 'BULK_UPLOAD_COMPLIANCE'"],
      ["the GPhC expiry or the percentage", "app_records", "NEW.model = 'Clinician'"],
    ])("when %s cannot be written, no document, date or file is left", async (_what, table, when) => {
      const c = await person({ gphcExpiry: day(5) });
      const before = storedFiles.length;
      await failing(table, when, async () => {
        const res = await save([{ clinicianId: c, catalogueId: id.NDA, fileName: "bulk.pdf" }, { clinicianId: c, catalogueId: id.GPhC, expiryDate: day(400), fileName: "bulk.pdf" }]);
        expect(res.status).toBe(500);
      });
      expect(await (ClinicianComplianceDoc as any).find({ clinician: c }).lean()).toEqual([]);
      expect((await (Clinician as any).findById(c).lean()).gphcExpiry).toBe(day(5));
      expect(storedFiles.length).toBe(before + 2);
      for (const file of storedFiles.slice(before)) expect(fs.existsSync(path.join(UPLOADS_DIR, file))).toBe(false);
    });

    it("somebody who is inactive or has left is refused, in the preview and when saving", async () => {
      for (const fields of [{ status: "inactive" }, { isActive: false }, { endDate: `${day(-2)}T00:00:00.000Z` }]) {
        const c = await person(fields);
        const row = { clinicianId: c, catalogueId: id.NDA, fileName: "bulk.pdf" };
        const preview = (await as("compliance_training", "post", `${V1}/bulk-upload/preview`).send({ documents: [row] })).body;
        expect(preview).toMatchObject({ ready: false, rows: [{ problem: expect.stringContaining("inactive or has left") }] });
        expect((await save([row])).status).toBe(400);
        expect(await (ClinicianComplianceDoc as any).find({ clinician: c }).lean()).toEqual([]);
      }
    });
  });

  describe("reminders are neither lost nor sent twice (CMP 07, CMP 08)", () => {
    const sentAbout = (doc: string) => (emailServiceDelegate.sendComplianceReminderEmail as any).mock.calls.filter((c: any) => c[0].documentId === doc).length;
    const reminders = async (doc: string) => (await query(`SELECT status FROM compliance_reminders_sent WHERE document_id = $1 AND audience = 'clinician'`, [doc])).rows.map((r: any) => r.status);

    it("one that was cut off while it was being sent goes out with a later run, and only then", async () => {
      const doc = await addDoc(await person(), "DBS", { expiryDate: day(7) });
      let seenWhileSending: string[] = [];
      (emailServiceDelegate.sendComplianceReminderEmail as any).mockImplementation(async (m: any) => { if (m.documentId === doc) seenWhileSending = await reminders(doc); });
      await sendClinicianReminders();
      expect(seenWhileSending).toEqual(["pending"]);
      expect(await reminders(doc)).toEqual(["sent"]);

      // As a run that was stopped leaves it.
      await query(`UPDATE compliance_reminders_sent SET status = 'pending', claimed_at = now() WHERE document_id = $1`, [doc]);
      await sendClinicianReminders();
      expect(sentAbout(doc)).toBe(1); // perhaps it is still being sent
      await query(`UPDATE compliance_reminders_sent SET claimed_at = now() - interval '16 minutes' WHERE document_id = $1`, [doc]);
      await sendClinicianReminders();
      await sendClinicianReminders();
      expect(sentAbout(doc)).toBe(2);
      expect(await reminders(doc)).toEqual(["sent"]);
    });

    it("the same for the weekly summary", async () => {
      const mails = () => (emailServiceDelegate.sendComplianceSummaryEmail as any).mock.calls.length;
      await sendWeeklySummaries();
      const first = mails();
      expect(first).toBeGreaterThan(0);
      const set = (age: string) => query(`UPDATE app_records SET data = data || '{"status":"pending"}', updated_at = now() - $1::interval WHERE model = 'compliance_summary_sent'`, [age]);
      await set("1 minute");
      await sendWeeklySummaries();
      expect(mails()).toBe(first);
      await set("16 minutes");
      await sendWeeklySummaries();
      expect(mails()).toBe(2 * first);
    });

    it("a run that is out of time leaves the rest for the next one", async () => {
      const doc = await addDoc(await person(), "DBS", { expiryDate: day(7) });
      expect((await sendClinicianReminders(Date.now(), Date.now() - 1)).postponed).toBeGreaterThan(0);
      expect([sentAbout(doc), await reminders(doc)]).toEqual([0, []]);
      expect((await sendClinicianReminders()).postponed).toBe(0);
      expect(sentAbout(doc)).toBe(1);
    });

    it("the days come from the catalogue, where they can be changed", async () => {
      const doc = await addDoc(await person(), "Passport", { expiryDate: day(40) });
      await sendClinicianReminders();
      expect(sentAbout(doc)).toBe(0);
      await setEntry("Passport", { reminderDays: [7, 45, 45] });
      try {
        expect((await query(`SELECT reminder_days FROM compliance_catalogue WHERE id = $1`, [id.Passport])).rows[0].reminder_days).toEqual([45, 7]);
        await sendClinicianReminders();
        expect(sentAbout(doc)).toBe(1);
        expect((await as("compliance_training", "put", `${V1}/catalogue/${id.Passport}`).send({ reminderDays: [-1] })).status).toBe(400);
      } finally { await setEntry("Passport", { reminderDays: [30, 14, 7, 0] }); }
    });

    it("a certificate that runs out is still announced while another one waits for review", async () => {
      const c = await person();
      const doc = await addDoc(c, "Mandatory Training", { status: "missing", expiryDate: null, fileUrl: "" });
      const url = `${docs(c)}/${doc}/certificates`;
      for (const [name, left] of [["Fire", 30], ["Safeguarding", 200]] as const) {
        const added = await as("super_admin", "post", url).field("name", name).field("expiryDate", day(left)).attach("file", PDF, { filename: "c.pdf", contentType: "application/pdf" });
        if (name === "Fire") await as("compliance_training", "post", `${url}/${added.body.certificate._id}/approve`).send({ version: await versionOf(doc, added.body.certificate._id) });
      }
      expect(await stored(doc)).toMatchObject({ status: "uploaded", expiryDate: day(30) });
      await sendClinicianReminders();
      expect(sentAbout(doc)).toBe(1);
    });
  });

  it("an imported entry with no file keeps counting while its file waits, and when that is rejected (section 10 pt16)", async () => {
    const c = await person();
    const imported = await addDoc(c, "DBS", { fileUrl: "", fileName: "", noFileOnRecord: true });
    const state = async () => { const { status, docId, renewal } = await seen("compliance_training", c, "DBS"); return [status, docId, renewal?.status ?? null]; };
    const file = (await upload("super_admin", c, "DBS", day(500), imported)).body.doc._id;
    expect(file).not.toBe(imported);
    expect(await state()).toEqual(["approved", imported, "uploaded"]);
    const reject = async (doc: string) => as("compliance_training", "post", `${docs(c)}/${doc}/reject`).send({ version: await versionOf(doc), reason: "Blurred" });
    expect((await reject(file)).status).toBe(200);
    expect(await state()).toEqual(["approved", imported, "rejected"]);
    const second = (await upload("super_admin", c, "DBS", day(400), imported)).body.doc._id;
    await as("compliance_training", "post", `${docs(c)}/${second}/approve`).send({ version: await versionOf(second) });
    expect((await state())[1]).toBe(second); // from now on the file counts, also when it expires first
  });

  describe("the catalogue says what a clinician may upload and see (CMP 01)", () => {
    it("upload: refused for the document and its certificates, also by its old name; the managers still can", async () => {
      const training = (await as("super_admin", "patch", `${docs(own)}/new`).send({ docName: "Mandatory Training" })).body.doc._id;
      for (const name of ["DBS", "Mandatory Training"]) await setEntry(name, { clinicianCanUpload: false });
      try {
        for (const name of ["DBS", "DBS Check/Update Service"]) expect((await upload("clinician", own, name)).status).toBe(403);
        const certificate = await as("clinician", "post", `${docs(own)}/${training}/certificates`).field("name", "Fire").field("expiryDate", day(90)).attach("file", PDF, { filename: "c.pdf", contentType: "application/pdf" });
        expect(certificate.status).toBe(403);
        expect((await upload("compliance_training", own, "DBS")).status).toBe(200);
      } finally { for (const name of ["DBS", "Mandatory Training"]) await setEntry(name, { clinicianCanUpload: true }); }
      expect((await upload("clinician", own, "DBS")).status).toBe(200);
    });

    it("view: not in any answer to the clinician, no file and no reminder; the managers see it", async () => {
      const doc = await addDoc(own, "CCG NMP", { expiryDate: day(7) });
      const link = (await as("clinician", "post", `${docs(own)}/${doc}/file-link`).send({})).body.url;
      await setEntry("CCG NMP", { visibleToClinician: false });
      try {
        for (const url of [docs(own), `${V1}/clinicians/${own}/percentage`, `${V1}/clinicians/${own}/pre-start`, `${V1}/clinicians/${own}/groups`]) {
          const res = await as("clinician", "get", url);
          expect([url, res.status]).toEqual([url, 200]);
          expect(JSON.stringify(res.body)).not.toContain("CCG NMP");
        }
        expect((await as("clinician", "post", `${docs(own)}/${doc}/file-link`).send({})).status).toBe(404);
        expect((await as("clinician", "get", `/api${link}`)).status).toBe(404);
        expect((await upload("clinician", own, "CCG NMP")).status).toBe(403);
        await sendClinicianReminders();
        expect((emailServiceDelegate.sendComplianceReminderEmail as any).mock.calls.some((c: any) => c[0].documentId === doc)).toBe(false);
        expect(await seen("compliance_training", own, "CCG NMP")).toMatchObject({ docId: doc });
      } finally { await setEntry("CCG NMP", { visibleToClinician: true }); }
    });
  });

  it("a link that somebody else uses is refused and audited; the file is not opened (CMP 11)", async () => {
    const doc = (await upload("super_admin", own, "Passport")).body.doc._id;
    const { url, fileName } = (await as("clinician", "post", `${docs(own)}/${doc}/file-link`).send({})).body;
    expect(fileName).toBe("cert.pdf");
    expect((await as("compliance_training", "get", `/api${url}`)).status).toBe(403);
    const [entry] = await audits("ACCESS_DENIED", doc);
    expect(entry).toMatchObject({ userId: uid.compliance_training });
    expect((await query(`SELECT 1 FROM compliance_file_access_log WHERE document_id = $1`, [doc])).rows).toEqual([]);
  });
});
