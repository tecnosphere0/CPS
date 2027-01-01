import fs from "fs";
import request from "supertest";
import pkg from "pg";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { query } from "../config/db.js";
import { setupTestDb } from "../scripts/setup-test-db.js";
import Clinician from "../models/Clinician.js";
import ClinicianComplianceDoc from "../models/ClinicianComplianceDoc.js";
import ComplianceDocument from "../models/ComplianceDocument.js";
import { toDateColumn } from "../lib/tableStore.js";
import { requiredForFrom } from "../config/complianceCatalogue.js";
import { COMPLIANCE_DOC_TYPES } from "../config/clinicianConfig.js";

/**
 * Module 06 / Step 1 — compliance data model: the catalogue (CMP 01), clinician documents (CMP 02),
 * certificates (CMP 04), reminders sent (CMP 07), file access log (CMP 11) and the move out of
 * app_records. Test data only.
 */
const MIGRATION = "prisma/migrations/20261226000000_module06_compliance_data_model/migration.sql";
const REVIEW_FIXES = "prisma/migrations/20270101000000_module06_review_fixes/migration.sql";
const ALL_TYPES = ["technician", "ip", "pharmacist"];
const bearer = (t: string) => `Bearer ${t}`;
const login = async (email: string) =>
  (await request(app).post("/api/auth/login").send({ email, password: process.env.TEST_PASSWORD })).body.token;
const newClinician = async (extra: any = {}) =>
  String((await (Clinician as any).create({ fullName: "Model Clin", clinicianType: "IP", ...extra }))._id);
const addDoc = (clinician: string, extra: any = {}) =>
  (ClinicianComplianceDoc as any).create({ clinician, docName: "DBS", ...extra });

describe("Module 06 / Step 1 — compliance data model", () => {
  let sa = "", training = "";

  beforeAll(async () => {
    await setupTestDb();
    sa = await login("superadmin@coreprescribing.co.uk");
    training = await login("training@coreprescribing.co.uk");
  });
  afterAll(async () => { await prisma.$disconnect(); });

  describe("migration", () => {
    // The tables are taken back to their old shape, migrated and checked inside one transaction that
    // is rolled back, so the rest of the suite never sees it.
    const client = new pkg.Client({ connectionString: process.env.TEST_DATABASE_URL });
    const sql = fs.readFileSync(MIGRATION, "utf8");
    const rows = async (text: string, params: any[] = []) => (await client.query(text, params)).rows;
    const put = (model: string, id: string, data: any) =>
      client.query(`INSERT INTO app_records (model, id, data) VALUES ($1, $2, $3)`, [model, id, JSON.stringify(data)]);
    const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    let user = "";

    beforeAll(async () => {
      await client.connect();
      await client.query("BEGIN");
      await client.query(`
        DROP TABLE compliance_file_access_log, compliance_reminders_sent, compliance_certificates, compliance_app_records_legacy;
        ALTER TABLE clinician_compliance_docs DROP COLUMN catalogue_id, DROP COLUMN no_file_on_record, DROP COLUMN updated_at;
        DROP TABLE compliance_catalogue;
        DELETE FROM app_records;`);
      user = (await rows(`SELECT id FROM users WHERE role = 'finance'`))[0].id;

      await put("ComplianceDocument", id(1), { name: "DBS Check/Update Service", mandatory: true, expirable: true, defaultExpiryDays: 365, displayOrder: 2 });
      await put("ComplianceDocument", id(2), { name: "CV", mandatory: true, expirable: false, defaultExpiryDays: 0, createdBy: "gone" });
      await put("ComplianceDocument", id(3), { name: "cv", mandatory: true });
      await put("Clinician", id(10), { fullName: "Only In Records", clinicianType: "IP", user, opsLead: "gone", startDate: "2026-02-01T23:30:00.000Z" });
      await put("ClinicianComplianceDoc", id(20), { clinician: id(10), docName: "DBS Check/Update Service", docKey: "", status: "approved", fileUrl: "", approvedBy: user, approvedAt: "2026-05-01T10:00:00.000Z", expiryDate: "2027-03-28T23:30:00.000Z" });
      await put("ClinicianComplianceDoc", id(21), { clinician: id(10), docName: "CV", docKey: null, status: "uploaded", fileUrl: "/uploads/cv.pdf", expiryDate: "2027-07-14" });
      await put("ClinicianComplianceDoc", id(22), { clinician: id(10), docName: "Passport", docKey: "passport", status: "rejected", rejectedBy: "gone", rejectReason: "Blurred", expiryDate: "2027-02-31" });
      // Statuses that the new table does not have.
      await put("Clinician", id(11), { fullName: "Old Statuses", clinicianType: "IP" });
      await put("ClinicianComplianceDoc", id(24), { clinician: id(11), docName: "CV", status: "verified", fileUrl: "/uploads/old.pdf" });
      await put("ClinicianComplianceDoc", id(25), { clinician: id(11), docName: "Passport", status: "pending", fileUrl: "" });
      await put("ClinicianComplianceDoc", id(23), { clinician: id(99), docName: "CV", status: "uploaded" });
      await client.query(sql);
    });
    afterAll(async () => { await client.query("ROLLBACK"); await client.end(); });

    it("has the 10 documents, required for every type and before the start, with no assumed validity", async () => {
      const required = await rows(`SELECT * FROM compliance_catalogue WHERE required_for <> '{}'`);
      expect(required.map((r) => r.name).sort()).toEqual([...COMPLIANCE_DOC_TYPES].sort());
      for (const r of required) {
        expect(r.required_for).toEqual(ALL_TYPES);
        expect(r.pre_start_required).toBe(true);
        expect(r.default_validity_days).toBeNull();
      }
      expect(required.find((r) => r.name === "Mandatory Training").category).toBe("training");
    });

    it("turns the existing DBS entry into DBS, and keeps the other entries as optional", async () => {
      const [dbs] = await rows(`SELECT * FROM compliance_catalogue WHERE id = $1`, [id(1)]);
      expect(dbs).toMatchObject({ name: "DBS", aliases: ["DBS Check/Update Service"], expires: true });
      const extras = await rows(`SELECT name, pre_start_required FROM compliance_catalogue WHERE required_for = '{}' ORDER BY name`);
      expect(extras.map((r) => r.name.toLowerCase())).toEqual(["cv", "cv (2)"]);
      expect(extras.every((r) => r.pre_start_required === false)).toBe(true);
    });

    it("moves each document to its clinician, creating the missing clinicians row", async () => {
      const [clinician] = await rows(`SELECT *, start_date::text AS start FROM clinicians WHERE id = $1`, [id(10)]);
      expect(clinician).toMatchObject({ full_name: "Only In Records", user_id: user, ops_lead_id: null, start: "2026-02-01" });

      const docs = await rows(`SELECT *, expiry_date::text AS expiry FROM clinician_compliance_docs WHERE clinician_id = $1 ORDER BY id`, [id(10)]);
      expect(docs).toHaveLength(3);
      expect(docs[0]).toMatchObject({ id: id(20), catalogue_id: id(1), doc_key: id(1), status: "approved", expiry: "2027-03-28", no_file_on_record: true, approved_by: user });
      expect(docs[1]).toMatchObject({ catalogue_id: id(2), expiry: "2027-07-14", no_file_on_record: false, file_url: "/uploads/cv.pdf" });
      expect(docs[2]).toMatchObject({ doc_key: "passport", status: "rejected", reject_reason: "Blurred", expiry: null, rejected_by: null });
      expect(docs[2].catalogue_id).not.toBeNull();
    });

    it("keeps every original row, and leaves one that has no clinician where it was", async () => {
      expect(await rows(`SELECT model, count(*)::int AS n FROM compliance_app_records_legacy GROUP BY 1 ORDER BY 1`))
        .toEqual([{ model: "ClinicianComplianceDoc", n: 6 }, { model: "ComplianceDocument", n: 3 }]);
      expect(await rows(`SELECT id FROM app_records WHERE model IN ('ComplianceDocument','ClinicianComplianceDoc')`)).toEqual([{ id: id(23) }]);
    });

    it("an old status that the table does not have: a file waits for review, no file is missing; never approved", async () => {
      expect(await rows(`SELECT id, status FROM clinician_compliance_docs WHERE clinician_id = $1 ORDER BY id`, [id(11)]))
        .toEqual([{ id: id(24), status: "uploaded" }, { id: id(25), status: "missing" }]);
    });

    it("a second server that starts at the same time waits until the first has finished", async () => {
      const other = new pkg.Client({ connectionString: process.env.TEST_DATABASE_URL });
      await other.connect();
      try {
        expect((await other.query(`SELECT pg_try_advisory_xact_lock(hashtext('cps-module06-migration')) AS free`)).rows[0].free).toBe(false);
      } finally { await other.end(); }
      expect(fs.readFileSync(REVIEW_FIXES, "utf8")).toContain("pg_advisory_xact_lock(hashtext('cps-module06-migration'))");
    });

    it("then the reminder days go into the catalogue once, and what was sent counts as sent", async () => {
      const fixes = fs.readFileSync(REVIEW_FIXES, "utf8");
      await client.query(`ALTER TABLE compliance_reminders_sent DROP COLUMN IF EXISTS status, DROP COLUMN IF EXISTS claimed_at`);
      await client.query(`INSERT INTO compliance_reminders_sent (document_id, audience, reminder_point, expiry_date, sent_on) VALUES ($1, 'clinician', 30, '2027-03-28', '2027-02-26')`, [id(20)]);
      await client.query(fixes);
      const days = async (name: string) => (await rows(`SELECT reminder_days FROM compliance_catalogue WHERE name = $1`, [name]))[0].reminder_days;
      expect([await days("Mandatory Training"), await days("DBS")]).toEqual([[60, 30, 7, 0], [30, 14, 7, 0]]);
      expect(await rows(`SELECT status FROM compliance_reminders_sent`)).toEqual([{ status: "sent" }]);
      await client.query(`UPDATE compliance_catalogue SET reminder_days = '{45}' WHERE name = 'DBS'`);
      await client.query(fixes);
      expect(await days("DBS")).toEqual([45]);
    });

    it("changes nothing when it runs again, even after CPS edits the catalogue", async () => {
      await client.query(`DELETE FROM compliance_catalogue WHERE name = 'Passport'`);
      await client.query(`UPDATE compliance_catalogue SET required_for = '{ip}' WHERE name = 'GPhC'`);
      const snapshot = async () => [
        await rows(`SELECT * FROM compliance_catalogue ORDER BY id`),
        await rows(`SELECT * FROM clinician_compliance_docs ORDER BY id`),
      ];
      const before = await snapshot();
      await client.query(`DROP TABLE _m06_first_run, _m06_spec, _m06_clinicians`); // ON COMMIT DROP in a real run
      await client.query(sql);
      expect(await snapshot()).toEqual(before);
    });
  });

  describe("clinician documents (CMP 02)", () => {
    it("is stored in the table, under a clinicians row, linked to the catalogue by name or old name", async () => {
      const c = await newClinician();
      const doc = await addDoc(c, { docName: "Indemnity Insurance Certificate", expiryDate: "2027-03-28T23:30:00.000Z" });
      const { rows } = await query(
        `SELECT d.expiry_date::text AS expiry, k.name, d.doc_key = k.id::text AS keyed
           FROM clinician_compliance_docs d JOIN clinicians c ON c.id = d.clinician_id JOIN compliance_catalogue k ON k.id = d.catalogue_id
          WHERE d.id = $1`, [doc._id]);
      expect(rows).toEqual([{ expiry: "2027-03-28", name: "Indemnity", keyed: true }]);
      expect((await query(`SELECT 1 FROM app_records WHERE model = 'ClinicianComplianceDoc'`)).rows).toHaveLength(0);
    });

    it("gives an expiry date back as the same calendar day", async () => {
      const c = await newClinician();
      for (const day of ["2027-01-01", "2027-03-28", "2027-10-31", "2028-02-29"]) {
        const doc = await addDoc(c, { expiryDate: day });
        expect((await (ClinicianComplianceDoc as any).findById(doc._id).lean()).expiryDate).toBe(day);
      }
    });

    it("refuses a value that is not a date, and a document with no clinician", async () => {
      expect(() => toDateColumn("2027-02-31")).toThrow(/not a valid date/);
      expect(() => toDateColumn("next week")).toThrow(/not a valid date/);
      expect(toDateColumn("")).toBeNull();
      await expect((ClinicianComplianceDoc as any).create({ docName: "DBS" })).rejects.toThrow(/clinician is required/);
      const c = await newClinician();
      const res = await request(app).patch(`/api/v1/compliance/clinicians/${c}/documents/new`).set("Authorization", bearer(sa))
        .send({ docName: "DBS", expiryDate: "31/12/2027" });
      expect(res.status).toBe(400);
    });

    it("is linked again when its name changes", async () => {
      const c = await newClinician();
      const doc = await addDoc(c);
      const res = await request(app).patch(`/api/v1/compliance/clinicians/${c}/documents/${doc._id}`).set("Authorization", bearer(sa)).send({ docName: "Passport" });
      expect(res.status).toBe(200);
      const passport = await (ComplianceDocument as any).findOne({ name: "Passport" }).lean();
      expect(res.body.doc).toMatchObject({ catalogueId: passport._id, docKey: passport._id });
    });

    it("drops the 'no file on record' flag once a file is attached", async () => {
      const doc = await addDoc(await newClinician(), { status: "approved", noFileOnRecord: true });
      expect(doc.noFileOnRecord).toBe(true);
      const saved = await (ClinicianComplianceDoc as any).findByIdAndUpdate(doc._id, { fileUrl: "/uploads/dbs.pdf" }, { new: true }).lean();
      expect(saved.noFileOnRecord).toBe(false);
    });

    it("refuses a status outside the five", async () => {
      await expect(addDoc(await newClinician(), { status: "verified" })).rejects.toThrow(/status_check/);
    });
  });

  it("the GDPR export has the person's documents and certificates, with the expiry day unchanged", async () => {
    const user = await prisma.user.findFirst({ where: { email: "clinician@coreprescribing.co.uk" } });
    const doc = await addDoc(user!.id, { docName: "Mandatory Training", status: "approved", expiryDate: "2027-07-01" });
    await query(`INSERT INTO compliance_certificates (document_id, name, expiry_date) VALUES ($1, 'Fire safety', '2027-07-01')`, [doc._id]);
    const res = await request(app).get(`/api/auth/users/${user!.id}/export`).set("Authorization", bearer(sa));
    expect(res.status).toBe(200);
    const exported = (function find(v: any): any {
      if (v?.id === doc._id) return v;
      return v && typeof v === "object" ? Object.values(v).map(find).find(Boolean) : undefined;
    })(res.body);
    expect(exported).toMatchObject({ doc_name: "Mandatory Training", expiry_date: "2027-07-01", certificates: [{ name: "Fire safety", expiry_date: "2027-07-01" }] });
    expect(JSON.stringify(res.body)).not.toContain("storage_path");
  });

  describe("catalogue (CMP 01)", () => {
    const create = (body: any) => request(app).post("/api/v1/compliance/catalogue").set("Authorization", bearer(sa)).send(body);

    it("stores the clinician types a document is required for; mandatory and applicableTo follow from it", async () => {
      const res = await create({ name: "Model Doc A", requiredFor: ["ip"] });
      expect(res.status).toBe(201);
      expect(res.body.doc).toMatchObject({ requiredFor: ["ip"], mandatory: true, applicableTo: ["ip"], defaultExpiryDays: null, expirable: null });
      const put = await request(app).put(`/api/v1/compliance/catalogue/${res.body.doc._id}`).set("Authorization", bearer(sa)).send({ mandatory: false });
      expect(put.body.doc).toMatchObject({ requiredFor: [], mandatory: false, applicableTo: ["Clinician"] });
    });

    it("refuses PCN and Practice, and a name already in use", async () => {
      expect((await create({ name: "Model Doc B", applicableTo: ["PCN"] })).status).toBe(400);
      expect((await create({ name: "Model Doc B", requiredFor: ["Practice"] })).status).toBe(400);
      expect((await create({ name: "dbs" })).status).toBe(409);
    });

    it("saves an entry whose expiry settings are still open, as the edit screen sends it back (pt22)", async () => {
      const gphc = await (ComplianceDocument as any).findOne({ name: "GPhC" }).lean();
      const { name, displayOrder, mandatory, expirable, active, defaultExpiryDays, defaultReminderDays } = gphc;
      const res = await request(app).put(`/api/v1/compliance/catalogue/${gphc._id}`).set("Authorization", bearer(sa))
        .send({ name, displayOrder, mandatory, expirable, active, defaultExpiryDays, defaultReminderDays, notes: "Checked" });
      expect(res.status).toBe(200);
      expect(res.body.doc).toMatchObject({ notes: "Checked", requiredFor: ALL_TYPES, preStartRequired: true, expirable: null, defaultExpiryDays: null });
    });

    it("an edit that says nothing about who it is for leaves that alone", () => {
      expect(requiredForFrom({}, ["ip"])).toEqual(["ip"]);
      expect(requiredForFrom({ mandatory: true }, ["ip"])).toEqual(["ip"]);
      expect(requiredForFrom({ applicableTo: ["Clinician"] }, [])).toEqual([]);
      expect(requiredForFrom({ applicableTo: ["All"] })).toEqual(ALL_TYPES);
    });
  });

  describe("certificates, reminders and the file access log", () => {
    it("a document has several certificates, each with its own expiry, deleted with it (CMP 04)", async () => {
      const doc = await addDoc(await newClinician(), { docName: "Mandatory Training" });
      for (const [name, expiry] of [["Fire safety", "2027-05-01"], ["Safeguarding", "2027-02-01"]])
        await query(`INSERT INTO compliance_certificates (document_id, name, file_url, expiry_date) VALUES ($1, $2, '/uploads/x.pdf', $3)`, [doc._id, name, expiry]);
      const earliest = await query(`SELECT min(expiry_date)::text AS d FROM compliance_certificates WHERE document_id = $1`, [doc._id]);
      expect(earliest.rows[0].d).toBe("2027-02-01");
      await (ClinicianComplianceDoc as any).findByIdAndDelete(doc._id);
      expect((await query(`SELECT 1 FROM compliance_certificates WHERE document_id = $1`, [doc._id])).rows).toHaveLength(0);
    });

    it("a reminder point is stored once for one expiry date, whatever day it is sent (CMP 07)", async () => {
      const doc = await addDoc(await newClinician());
      const send = (point: number, sentOn: string, expiry = "2027-06-30", audience = "clinician") =>
        query(`INSERT INTO compliance_reminders_sent (document_id, audience, reminder_point, expiry_date, sent_on)
               VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING RETURNING id`, [doc._id, audience, point, expiry, sentOn]).then((r: any) => r.rows.length);
      expect(await send(30, "2027-05-31")).toBe(1);
      expect(await send(30, "2027-05-31")).toBe(0);
      expect(await send(30, "2027-06-01")).toBe(0);
      expect(await send(14, "2027-06-16")).toBe(1);
      expect(await send(30, "2027-05-31", "2027-06-30", "management")).toBe(1);
      expect(await send(30, "2028-05-31", "2028-06-30")).toBe(1); // renewed
    });

    it("the access log keeps its entry after the document is deleted (CMP 11)", async () => {
      const c = await newClinician();
      const doc = await addDoc(c);
      const user = await prisma.user.findFirst({ where: { email: "training@coreprescribing.co.uk" } });
      const { rows } = await query(
        `INSERT INTO compliance_file_access_log (user_id, document_id, clinician_id, doc_name, file_name) VALUES ($1, $2, $3, 'DBS', 'dbs.pdf') RETURNING id, accessed_at`,
        [user!.id, doc._id, c]);
      expect(rows[0].accessed_at).toBeInstanceOf(Date);
      await (ClinicianComplianceDoc as any).findByIdAndDelete(doc._id);
      expect((await query(`SELECT document_id, doc_name FROM compliance_file_access_log WHERE id = $1`, [rows[0].id])).rows)
        .toEqual([{ document_id: null, doc_name: "DBS" }]);
    });
  });
});
