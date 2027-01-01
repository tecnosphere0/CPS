import dotenv from "dotenv";
dotenv.config();
import { createHash } from "crypto";
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { query } from "../config/db.js";
import { setupTestDb } from "../scripts/setup-test-db.js";
import Clinician from "../models/Clinician.js";
import ClinicianClientHistory from "../models/ClinicianClientHistory.js";
import ClinicianComplianceDoc from "../models/ClinicianComplianceDoc.js";
import ComplianceCertificate from "../models/ComplianceCertificate.js";
import PCN from "../models/PCN.js";
import Practice from "../models/Practice.js";
import User from "../models/User.js";
import { COMPLIANCE_DOC_TYPES } from "../config/clinicianConfig.js";
import { ukDay } from "../lib/clinicianCompliance.js";
import { reportCsv } from "../lib/complianceReportExport.js";
import { pdfText } from "./helpers/pdfText.js";

/**
 * Module 06 / Step 6: the list, report, export and expiry view (CMP 09), the clinician view (CMP 10), who may see what
 * (CMP 11), retention (CMP 13) and the external read (CMP 14). Test data only.
 */
const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD required");

const V1 = "/api/v1/compliance";
const EXTERNAL = "/api/v1/external/compliance";
const EMAILS: Record<string, string> = {
  super_admin: "superadmin", compliance_training: "training", ops_manager: "ops", workforce: "workforce", director: "director", finance: "finance", clinician: "clinician",
};
const ROLES = Object.keys(EMAILS);
const STAFF = ["super_admin", "compliance_training", "ops_manager", "workforce", "director"];
const MANAGERS = ["super_admin", "compliance_training"];
const day = (offset: number) => new Date(Date.parse(ukDay()) + offset * 86_400_000).toISOString().slice(0, 10);

describe("Module 06 / Step 6: screens, report, clinician view and external read", () => {
  const tok: Record<string, string> = {};
  const uid: Record<string, string> = {};
  const id: Record<string, string> = {};    // catalogue entries by name
  const who: Record<string, string> = {};   // clinicians by first name
  let otherOps = "", north = "", south = "";
  const externalKeys = process.env.EXTERNAL_API_KEYS;

  const as = (role: string, method: "get" | "post" | "delete", url: string) =>
    request(app)[method](url).set("Authorization", `Bearer ${tok[role]}`).set("X-Forwarded-For", `10.3.0.${ROLES.indexOf(role) + 1}`);
  const get = async (role: string, url: string) => {
    const res = await as(role, "get", url);
    expect(res.status).toBe(200);
    return res.body;
  };
  const addDoc = async (clinician: string, docName: string, fields: any = {}) =>
    (await (ClinicianComplianceDoc as any).create({ clinician, docName, status: "approved", expiryDate: day(300), fileUrl: "http://localhost:5000/uploads/x.pdf", fileName: "secret-name.pdf", ...fields }))._id;
  const names = (rows: any[]) => rows.map((r) => (r.fullName ?? r.clinicianName).split(" ")[0]).sort();
  const listed = async (role: string, filters = "") => names((await get(role, `${V1}/clinicians?${filters}`)).clinicians);

  beforeAll(async () => {
    await setupTestDb();
    app.set("trust proxy", 1);
    for (const role of ROLES) {
      const email = `${EMAILS[role]}@coreprescribing.co.uk`;
      tok[role] = (await request(app).post("/api/auth/login").set("X-Forwarded-For", `10.3.0.${ROLES.indexOf(role) + 1}`).send({ email, password: testPassword })).body.token;
      expect(tok[role]).toBeTruthy();
      uid[role] = (await prisma.user.findFirst({ where: { email } }))!.id;
    }
    otherOps = (await (User as any).create({ fullName: "Olga Other", email: "step6.ops@example.test", role: "ops_manager" }))._id;
    for (const { id: entry, name } of (await query(`SELECT id, name FROM compliance_catalogue`)).rows) id[name] = entry;

    const make = async (name: string, fields: any = {}) => {
      who[name] = (await (Clinician as any).create({ fullName: `${name} Screens`, clinicianType: "IP", opsLead: uid.ops_manager, status: "active", ...fields }))._id;
    };
    await make("Ann", { user: uid.clinician });                                   // all 10 valid
    await make("Ben");                                                            // 8 of 10: DBS expired, Passport missing
    await make("Cat", { clinicianType: "Technician", opsLead: otherOps });        // Indemnity rejected, nothing else
    await make("Dan", { opsLead: otherOps, status: "onboarding" });               // nothing
    await make("Eve", { status: "inactive" });
    await make("Fay", { endDate: `${day(-1)}T00:00:00.000Z` });                   // has left
    for (const name of COMPLIANCE_DOC_TYPES) {
      await addDoc(who.Ann, name);
      if (name !== "Passport") await addDoc(who.Ben, name, name === "DBS" ? { status: "expired", expiryDate: day(-3) } : {});
    }
    await addDoc(who.Cat, "Indemnity", { status: "rejected", rejectReason: "Not legible" });
    await addDoc(who.Eve, "DBS", { expiryDate: day(3) });
    await addDoc(who.Fay, "DBS", { expiryDate: day(3) });

    north = (await (PCN as any).create({ name: "North PCN" }))._id;
    south = (await (PCN as any).create({ name: "South PCN" }))._id;
    const practice = (await (Practice as any).create({ name: "South Surgery", pcn: south }))._id;
    const place = (clinician: string, fields: any) => (ClinicianClientHistory as any).create({ clinician, status: "active", ...fields });
    await place(who.Ann, { pcn: north });
    await place(who.Ben, { pcn: north, endDate: day(-10) });                      // no longer there
    await place(who.Cat, { practice });                                           // counts for the PCN of the practice
    await query(`INSERT INTO shifts (clinician_id, practice_id, client_id, date, status) VALUES ($1, $2, NULL, $3, 'working'), ($4, $2, NULL, $5, 'working')`,
      [who.Dan, practice, day(5), who.Ben, day(-5)]);
  });
  afterAll(async () => {
    if (externalKeys === undefined) delete process.env.EXTERNAL_API_KEYS; else process.env.EXTERNAL_API_KEYS = externalKeys;
    await prisma.$disconnect();
  });

  describe("who may open what (section 4)", () => {
    const routes: Array<[string, string, string[]]> = [
      ["the list", `${V1}/clinicians`, STAFF], ["the filters", `${V1}/filters`, STAFF], ["the expiry view", `${V1}/expiry`, STAFF],
      ["the report", `${V1}/report`, MANAGERS], ["the CSV export", `${V1}/report/export?format=csv`, MANAGERS], ["the PDF export", `${V1}/report/export?format=pdf`, MANAGERS],
      ["the review queue", `${V1}/review-queue`, MANAGERS], ["the chase list", `${V1}/chase-list`, MANAGERS],
    ];
    it.each(routes)("%s", async (_name, url, allowed) => {
      for (const role of ROLES) expect([role, (await as(role, "get", url)).status]).toEqual([role, allowed.includes(role) ? 200 : 403]);
      expect((await request(app).get(url).set("X-Forwarded-For", "10.3.0.99")).status).toBe(401);
    });

    it("finance has no access to a clinician's compliance either", async () => {
      for (const part of ["documents", "percentage", "pre-start", "groups"]) expect((await as("finance", "get", `${V1}/clinicians/${who.Ann}/${part}`)).status).toBe(403);
    });

    it("an ops_manager sees their own staff only, in every view", async () => {
      expect(await listed("ops_manager")).toEqual(["Ann", "Ben"]);
      expect(await listed("ops_manager", `opsManager=${otherOps}`)).toEqual([]);
      expect(await listed("ops_manager", `client=${south}`)).toEqual([]);
      const options = await get("ops_manager", `${V1}/filters`);
      expect(options.opsManagers.map((o: any) => o._id)).toEqual([uid.ops_manager]);
      expect(options.clients.map((c: any) => c.name)).toEqual(["North PCN"]);
      const late = await addDoc(who.Dan, "DBS", { expiryDate: day(5) });
      const seen = async (role: string) => names((await get(role, `${V1}/expiry`)).bands.flatMap((b: any) => b.documents));
      expect(await seen("ops_manager")).toEqual(["Ben"]);
      expect(await seen("workforce")).toEqual(["Ben", "Dan"]);
      await (ClinicianComplianceDoc as any).findByIdAndDelete(late);
    });

    it("the roles without files get status, expiry date and percentage, and no file is opened for them (CMP 11)", async () => {
      const doc = (await (ClinicianComplianceDoc as any).find({ clinician: who.Ann }).lean())[0];
      for (const role of ["ops_manager", "workforce", "director"]) {
        const everything = JSON.stringify([
          await get(role, `${V1}/clinicians?document=${id.DBS}`), await get(role, `${V1}/expiry`), await get(role, `${V1}/clinicians/${who.Ann}/documents`),
        ]);
        for (const hidden of ["fileUrl", "fileName", "secret-name", "hasFile", "rejectReason", "storagePath"]) expect(everything).not.toContain(hidden);
        expect((await as(role, "post", `${V1}/clinicians/${who.Ann}/documents/${doc._id}/file-link`).send({})).status).toBe(403);
      }
    });
  });

  describe("the list and its filters (CMP 09)", () => {
    it("current clinicians, each with their percentage", async () => {
      const { clinicians, total } = await get("compliance_training", `${V1}/clinicians`);
      expect(total).toBe(4);
      expect(names(clinicians)).toEqual(["Ann", "Ben", "Cat", "Dan"]); // not the inactive one, not the leaver
      expect(clinicians.map((c: any) => [c.percentage, c.valid, c.required])).toEqual([[100, 10, 10], [80, 8, 10], [0, 0, 10], [0, 0, 10]]);
    });

    it("by ops manager, clinician type, name and client", async () => {
      expect(await listed("director", `opsManager=${otherOps}`)).toEqual(["Cat", "Dan"]);
      expect(await listed("director", "clinicianType=technician")).toEqual(["Cat"]);
      expect(await listed("director", "search=ann")).toEqual(["Ann"]);
      expect(await listed("director", `client=${north}`)).toEqual(["Ann"]);         // a placement that ended does not count
      expect(await listed("director", `client=${south}`)).toEqual(["Cat", "Dan"]);  // a practice of the PCN, and a coming shift
      expect(await listed("director", `client=${south}&clinicianType=IP`)).toEqual(["Dan"]);
      expect(await listed("director", "opsManager=&client=&document=&clinicianType=&search=")).toHaveLength(4);
      expect((await as("director", "get", `${V1}/clinicians?document=nonsense`)).status).toBe(400);
    });

    it("by document: its state for each clinician who must hold it", async () => {
      const states = async () => Object.fromEntries((await get("workforce", `${V1}/clinicians?document=${id.DBS}`)).clinicians.map((c: any) => [c.fullName.split(" ")[0], [c.document.status, c.document.expiryDate, c.percentage]]));
      expect(await states()).toEqual({ Ann: ["approved", day(300), 100], Ben: ["expired", day(-3), 80], Cat: ["missing", null, 0], Dan: ["missing", null, 0] });
      await query(`UPDATE compliance_catalogue SET required_for = '{ip}' WHERE id = $1`, [id.DBS]);
      try { expect(Object.keys(await states())).toEqual(["Ann", "Ben", "Dan"]); }
      finally { await query(`UPDATE compliance_catalogue SET required_for = '{technician,ip,pharmacist}' WHERE id = $1`, [id.DBS]); }
    });

    it("the filters offer what occurs", async () => {
      const options = await get("super_admin", `${V1}/filters`);
      expect(options.clients.map((c: any) => c.name)).toEqual(["North PCN", "South PCN"]);
      expect(options.opsManagers).toHaveLength(2);
      expect(options.documents).toHaveLength(10);
      expect(options.clinicianTypes).toEqual(["technician", "ip", "pharmacist"]);
    });
  });

  describe("the report and its export (CMP 09)", () => {
    it("fully compliant, the others with what is missing, rejected or expired, and the overall percentage", async () => {
      const report = await get("compliance_training", `${V1}/report`);
      expect(report).toMatchObject({ overallPercentage: 45, totalClinicians: 4, fullyCompliantCount: 1, notCompliantCount: 3 }); // 18 of 40
      expect(names(report.fullyCompliant)).toEqual(["Ann"]);
      const ben = report.notCompliant.find((c: any) => c._id === who.Ben);
      expect(ben.shortfalls).toEqual(expect.arrayContaining([{ document: "DBS", status: "expired", expiryDate: day(-3) }, { document: "Passport", status: "missing", expiryDate: null }]));
      expect(ben.shortfalls).toHaveLength(2);
      expect(report.notCompliant.find((c: any) => c._id === who.Cat).shortfalls).toContainEqual(expect.objectContaining({ document: "Indemnity", status: "rejected" }));
    });

    it("of one document: who has it and who does not", async () => {
      const report = await get("super_admin", `${V1}/report?document=${id.Indemnity}`);
      expect(report).toMatchObject({ overallPercentage: 50, fullyCompliantCount: 2, filters: { document: "Indemnity" } });
      expect(report.notCompliant.every((c: any) => c.shortfalls.length === 1)).toBe(true);
    });

    it.each(["", "ops", "ops-document"])("CSV and PDF say the same as the screen (filters: %s)", async (which) => {
      const filters = which === "" ? "" : `opsManager=${uid.ops_manager}${which === "ops-document" ? `&document=${id.DBS}` : ""}`;
      const report = await get("compliance_training", `${V1}/report?${filters}`);
      const file = async (format: string) => {
        const res = await as("compliance_training", "get", `${V1}/report/export?format=${format}&${filters}`).buffer(true)
          .parse((r: any, done: any) => { const parts: Buffer[] = []; r.on("data", (p: Buffer) => parts.push(p)); r.on("end", () => done(null, Buffer.concat(parts))); });
        expect(res.status).toBe(200);
        expect(res.headers["content-disposition"]).toBe(`attachment; filename="compliance-report-${ukDay()}.${format}"`);
        return res.body as Buffer;
      };
      const csv = (await file("csv")).toString("utf8");
      const pdf = await file("pdf");
      expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
      const text = pdfText(pdf);
      expect(csv).toContain(`Overall compliance,${report.overallPercentage}%`);
      expect(text).toContain(`Overallcompliance:${report.overallPercentage}%`);
      expect(text).toContain(`Fullycompliantclinicians:${report.fullyCompliantCount}of${report.totalClinicians}`);
      expect(text).toContain(`Notfullycompliant(${report.notCompliantCount})`);
      expect(text).toContain(`Fullycompliant(${report.fullyCompliantCount})`);

      const rows = csv.split("\r\n").filter((line) => /,(Yes|No),/.test(line));
      expect(rows).toHaveLength(report.totalClinicians);
      for (const c of [...report.fullyCompliant, ...report.notCompliant]) {
        const row = rows.find((line) => line.startsWith(c.fullName))!;
        expect(row).toContain(`,${c.shortfalls.length ? "No" : "Yes"},${c.percentage}%,${c.valid},${c.required},`);
        expect(text).toContain(c.fullName.replace(/\s/g, ""));
        for (const s of c.shortfalls) {
          expect(row).toContain(`${s.document}: ${s.status}`);
          expect(text).toContain(`${s.document}:${s.status}`.replace(/\s/g, ""));
        }
      }
      if (which) { expect(csv).toContain("Ops manager,"); expect(csv).not.toContain("Cat Screens"); }
    });

    it("an export is audited, and its format is checked", async () => {
      await as("super_admin", "get", `${V1}/report/export?format=csv&clinicianType=IP`);
      const entry: any = await prisma.auditLog.findFirst({ where: { action: "EXPORT_COMPLIANCE_REPORT" }, orderBy: { createdAt: "desc" } });
      expect(entry).toMatchObject({ after: { format: "csv", clinicians: 3 } });
      for (const format of ["", "xlsx"]) expect((await as("super_admin", "get", `${V1}/report/export?format=${format}`)).status).toBe(400);
    });

    it("the CSV quotes values and does not let a name run as a formula", () => {
      const base = { asOf: "2027-01-05", filters: {}, overallPercentage: 0, totalClinicians: 1, fullyCompliantCount: 0, notCompliantCount: 1, fullyCompliant: [] };
      const csv = reportCsv({ ...base, notCompliant: [{ fullName: '=HYPERLINK("x")', clinicianType: "IP", opsLeadName: "Smith, Jo", percentage: 0, valid: 0, required: 1, shortfalls: [] }] } as any);
      expect(csv).toContain(`"'=HYPERLINK(""x"")",IP,"Smith, Jo",No`);
    });
  });

  it("the expiry view puts each document in its band (CMP 09)", async () => {
    const days: Array<[string, number]> = [["DBS", -1], ["Indemnity", 0], ["Passport", 3], ["GPhC", 7], ["CCG NMP", 8], ["Prescribing Policies", 14], ["DPA", 15], ["NDA", 30], ["Confidentiality", 31]];
    for (const [name, left] of days) await addDoc(who.Dan, name, { expiryDate: day(left) });
    // Not an earlier document that was renewed, and not one that was never approved.
    await addDoc(who.Ann, "DBS", { expiryDate: day(2) });
    await addDoc(who.Cat, "DBS", { expiryDate: day(2), status: "uploaded" });
    const { bands } = await get("director", `${V1}/expiry?opsManager=${otherOps}`);
    expect(bands.map((b: any) => [b.key, b.documents.map((d: any) => [d.document, d.daysLeft])])).toEqual([
      ["expired", [["DBS", -1]]],
      ["upTo7", [["Indemnity", 0], ["Passport", 3], ["GPhC", 7]]],
      ["from8To14", [["CCG NMP", 8], ["Prescribing Policies", 14]]],
      ["from15To30", [["DPA", 15], ["NDA", 30]]],
    ]);
    const all = (await get("director", `${V1}/expiry`)).bands.flatMap((b: any) => b.documents);
    expect(names(all.filter((d: any) => d.document === "DBS"))).toEqual(["Ben", "Dan"]);
    const one = (await get("director", `${V1}/expiry?document=${id.GPhC}`)).bands.flatMap((b: any) => b.documents);
    expect(one.map((d: any) => d.document)).toEqual(["GPhC"]);
  });

  it("the review queue has the uploads that wait, also certificates and renewals (section 7)", async () => {
    const renewal = await addDoc(who.Ann, "Passport", { status: "uploaded", uploadedAt: new Date().toISOString() });
    const training = (await (ClinicianComplianceDoc as any).find({ clinician: who.Ben }).lean()).find((d: any) => d.docName === "Mandatory Training");
    await (ComplianceCertificate as any).create({ document: training._id, name: "Fire Safety", status: "uploaded", uploadedAt: "2026-01-01T10:00:00.000Z", expiryDate: day(90) });
    const { documents } = await get("compliance_training", `${V1}/review-queue?opsManager=${uid.ops_manager}`);
    expect(documents.map((d: any) => [d.clinicianName, d.document, d.certificate])).toEqual([["Ben Screens", "Mandatory Training", "Fire Safety"], ["Ann Screens", "Passport", null]]);
    expect(documents[1].docId).toBe(renewal);
    expect(JSON.stringify(documents)).not.toContain("fileUrl");
  });

  describe("the clinician view (CMP 10)", () => {
    it("their own documents, percentage and reminders", async () => {
      await addDoc(who.Ann, "Indemnity", { status: "rejected", rejectReason: "Wrong year", uploadedAt: new Date().toISOString() });
      const own = await get("clinician", `${V1}/clinicians/${who.Ann}/documents`);
      expect(own.percentage).toBe(100);
      expect(own.checklist.find((r: any) => r.name === "Indemnity")).toMatchObject({ status: "approved", expiryDate: day(300), renewal: { status: "rejected", rejectReason: "Wrong year" } });
      expect(own.reminders).toEqual([]);

      const doc = (await (ClinicianComplianceDoc as any).find({ clinician: who.Ann }).lean()).find((d: any) => d.docName === "NDA");
      const passport = (await (ClinicianComplianceDoc as any).find({ clinician: who.Ann }).lean()).find((d: any) => d.docName === "Passport" && d.status === "approved");
      await (ClinicianComplianceDoc as any).findByIdAndUpdate(doc._id, { expiryDate: day(12) });
      await (ClinicianComplianceDoc as any).findByIdAndUpdate(passport._id, { expiryDate: day(4) }); // its renewal waits for review
      expect((await get("clinician", `${V1}/clinicians/${who.Ann}/documents`)).reminders).toEqual([{ document: "NDA", expiryDate: day(12), daysLeft: 12 }]);
      await (ClinicianComplianceDoc as any).findByIdAndUpdate(doc._id, { expiryDate: day(-2) });
      expect((await get("clinician", `${V1}/clinicians/${who.Ann}/documents`)).reminders).toEqual([{ document: "NDA", expiryDate: day(-2), daysLeft: -2 }]);
    });

    it("never another clinician's documents or percentage, and no upload for them", async () => {
      for (const part of ["documents", "percentage", "pre-start", "groups"]) expect((await as("clinician", "get", `${V1}/clinicians/${who.Ben}/${part}`)).status).toBe(403);
      const res = await request(app).patch(`${V1}/clinicians/${who.Ben}/documents/new`).set("Authorization", `Bearer ${tok.clinician}`).set("X-Forwarded-For", "10.3.0.7")
        .field("docName", "DBS").field("expiryDate", day(100)).attach("file", Buffer.from("%PDF-1.4 test"), { filename: "a.pdf", contentType: "application/pdf" });
      expect(res.status).toBe(403);
    });
  });

  describe("retention (CMP 13)", () => {
    it("only super_admin deletes a document, with an audit entry", async () => {
      const doc = await addDoc(who.Dan, "Passport", { status: "expired", expiryDate: day(-400) });
      const url = `${V1}/clinicians/${who.Dan}/documents/${doc}`;
      for (const role of ROLES.filter((r) => r !== "super_admin")) expect([role, (await as(role, "delete", url)).status]).toEqual([role, 403]);
      expect((await as("super_admin", "delete", url)).status).toBe(200);
      const entry: any = await prisma.auditLog.findFirst({ where: { action: "DELETE_CLINICIAN_COMPLIANCE_DOC", entityId: doc }, orderBy: { createdAt: "desc" } });
      expect(entry?.before).toBeTruthy();
    });

    it("an expired document stays, also when an ops_manager deletes the clinician", async () => {
      const c = (await (Clinician as any).create({ fullName: "Gus Screens", clinicianType: "IP", opsLead: uid.ops_manager }))._id;
      const doc = await addDoc(c, "DBS", { status: "expired", expiryDate: day(-400) });
      expect((await as("ops_manager", "delete", `/api/clinicians/${c}`)).status).toBe(200);
      expect(await (ClinicianComplianceDoc as any).findById(doc).lean()).toMatchObject({ status: "expired", docName: "DBS" });
    });
  });

  describe("external read (CMP 14)", () => {
    const read = (key?: string) => { const r = request(app).get(EXTERNAL).set("X-Forwarded-For", "10.3.0.50"); return key ? r.set("Authorization", `Bearer ${key}`) : r; };
    beforeAll(() => {
      const account = (name: string, key: string, scopes: string[]) => ({ name, key_sha256: createHash("sha256").update(key).digest("hex"), scopes });
      process.env.EXTERNAL_API_KEYS = JSON.stringify([account("Reporting", "test-key-compliance", ["read:compliance"]), account("Rota tool", "test-key-rota", ["read:rota"])]);
    });

    it("gives only the decided fields", async () => {
      const res = await read("test-key-compliance");
      expect(res.status).toBe(200);
      const { total, clinicians } = res.body.data;
      expect(total).toBe(4);
      for (const c of clinicians) {
        expect(Object.keys(c).sort()).toEqual(["clinician_name", "clinician_type", "compliance_percentage", "documents"]);
        for (const d of c.documents) expect(Object.keys(d).sort()).toEqual(["document_type", "expiry_date", "status"]);
      }
      const ben = clinicians.find((c: any) => c.clinician_name === "Ben Screens");
      expect(ben).toMatchObject({ clinician_type: "IP" });
      expect(ben.documents).toContainEqual({ document_type: "DBS", status: "expired", expiry_date: day(-3) });
      expect(ben.documents).toContainEqual({ document_type: "Passport", status: "missing", expiry_date: null });
      const entry: any = await prisma.auditLog.findFirst({ where: { action: "EXTERNAL_READ_COMPLIANCE" }, orderBy: { createdAt: "desc" } });
      expect(entry?.after).toMatchObject({ service_account: "Reporting", clinicians: 4 });
    });

    it("refuses a key without read:compliance, an unknown key, no key, and the login of a user", async () => {
      expect((await read("test-key-rota")).status).toBe(403);
      for (const key of ["wrong", undefined, tok.super_admin]) expect((await read(key)).status).toBe(401);
      const keys = process.env.EXTERNAL_API_KEYS;
      delete process.env.EXTERNAL_API_KEYS;
      expect((await read("test-key-compliance")).status).toBe(401);
      process.env.EXTERNAL_API_KEYS = keys;
    });
  });
});
