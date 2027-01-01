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
import ComplianceCertificate from "../models/ComplianceCertificate.js";
import { signFileLink } from "../lib/complianceFiles.js";
import { allowRoles } from "../middleware/roleCheck.js";
import { requireComplianceRecord, COMPLIANCE_STAFF, COMPLIANCE_MANAGERS, COMPLIANCE_RECORD_ROLES, COMPLIANCE_FILE_ROLES } from "../lib/complianceAccess.js";
import { UPLOADS_DIR, storageService } from "../services/storageService.js";
import { COMPLIANCE_DOC_TYPES } from "../config/clinicianConfig.js";

/**
 * Module 06 / Step 2: the compliance API. Who may do what (section 4, section 10 pt9), opening files
 * (CMP 11), input checks (AUTH 14) and audit entries (AUTH 09). Test data only.
 */
const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD required");

const V1 = "/api/v1/compliance";
const EMAILS: Record<string, string> = {
  super_admin: "superadmin", director: "director", ops_manager: "ops", finance: "finance",
  compliance_training: "training", workforce: "workforce", clinician: "clinician",
};
const ROLES = Object.keys(EMAILS);
const PDF = Buffer.from("%PDF-1.4 test certificate");
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

describe("Module 06 / Step 2: compliance API", () => {
  const tok: Record<string, string> = {};
  const uid: Record<string, string> = {};
  let own = "";    // the test clinician; ops_manager is their ops lead
  let other = "";  // someone else's

  const as = (role: string, method: "get" | "post" | "put" | "patch" | "delete", url: string) =>
    // Each role calls from its own address, so that the request limit of one is not used up by the others.
    request(app)[method](url).set("Authorization", `Bearer ${tok[role]}`).set("X-Forwarded-For", `10.0.0.${ROLES.indexOf(role) + 1}`);
  const docs = (clinician: string) => `${V1}/clinicians/${clinician}/documents`;
  const addDoc = (clinician: string, fields: any = {}) =>
    (ClinicianComplianceDoc as any).create({ clinician, docName: "DBS", status: "uploaded", ...fields });
  const upload = async (role: string, clinician: string, docName = "DBS") => {
    const res = await as(role, "patch", `${docs(clinician)}/new`).field("docName", docName).field("expiryDate", day(400)).attach("file", PDF, { filename: "my cert.pdf", contentType: "application/pdf" });
    expect(res.status).toBe(200);
    return res.body.doc;
  };
  const stored = (id: string) => (ClinicianComplianceDoc as any).findById(id).lean();
  const audits = (action: string, resourceId?: string) =>
    prisma.auditLog.findMany({ where: { action, ...(resourceId && { entityId: resourceId }) }, orderBy: { createdAt: "desc" } }) as Promise<any[]>;
  const openings = async (documentId: string) =>
    (await query(`SELECT * FROM compliance_file_access_log WHERE document_id = $1 ORDER BY accessed_at`, [documentId])).rows;

  /** The files these tests have stored; other test runs can use the same folder at the same time. */
  const storedFiles: string[] = [];
  const store = storageService.uploadBuffer.bind(storageService);
  jest.spyOn(storageService, "uploadBuffer").mockImplementation(async (...args: any[]) => {
    const result = await (store as any)(...args);
    storedFiles.push(result.storedPath);
    return result;
  });

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
    await setupTestDb();
    app.set("trust proxy", 1); // for X-Forwarded-For, see `as`
    for (const [role, name] of Object.entries(EMAILS)) {
      const email = `${name}@coreprescribing.co.uk`;
      tok[role] = (await request(app).post("/api/auth/login").send({ email, password: testPassword })).body.token;
      expect(tok[role]).toBeTruthy();
      uid[role] = (await prisma.user.findFirst({ where: { email } }))!.id;
    }
    own = (await (Clinician as any).create({ fullName: "Own Clinician", clinicianType: "IP", user: uid.clinician, opsLead: uid.ops_manager, status: "active" }))._id;
    other = (await (Clinician as any).create({ fullName: "Other Clinician", clinicianType: "Technician", opsLead: uid.super_admin, status: "active" }))._id;
  });
  afterAll(async () => {
    for (const file of storedFiles) fs.rmSync(path.join(UPLOADS_DIR, file), { force: true });
    await prisma.$disconnect();
  });

  describe("who may do what (section 4)", () => {
    /** Each request with the roles that may make it; every other role gets 403. */
    const cases: Array<[string, "get" | "post" | "put" | "patch" | "delete", (d: any) => string, any, string[]]> = [
      ["read the catalogue",           "get",    () => `${V1}/catalogue`,                             undefined, ["super_admin", "compliance_training", "ops_manager", "workforce", "director"]],
      ["add to the catalogue",         "post",   () => `${V1}/catalogue`,                             {},        ["super_admin", "compliance_training"]],
      ["delete from the catalogue",    "delete", (d) => `${V1}/catalogue/${d._id}`,                   undefined, ["super_admin"]],
      ["see own staff's documents",    "get",    () => docs(own),                                     undefined, ["super_admin", "compliance_training", "ops_manager", "workforce", "director", "clinician"]],
      ["see others' documents",        "get",    () => docs(other),                                   undefined, ["super_admin", "compliance_training", "workforce", "director"]],
      ["see own staff's percentage",   "get",    () => `${V1}/clinicians/${own}/percentage`,          undefined, ["super_admin", "compliance_training", "ops_manager", "workforce", "director", "clinician"]],
      ["see others' percentage",       "get",    () => `${V1}/clinicians/${other}/percentage`,        undefined, ["super_admin", "compliance_training", "workforce", "director"]],
      ["see the compliance list",      "get",    () => `${V1}/clinicians`,                            undefined, ["super_admin", "compliance_training", "ops_manager", "workforce", "director"]],
      ["run the report",               "get",    () => `${V1}/report`,                                undefined, ["super_admin", "compliance_training"]],
      ["upload for the clinician",     "patch",  () => `${docs(own)}/new`,                            { docName: "NDA" }, ["super_admin", "compliance_training", "clinician"]],
      ["approve",                      "post",   (d) => `${docs(own)}/${d._id}/approve`,              {},        ["super_admin", "compliance_training"]],
      ["reject",                       "post",   (d) => `${docs(own)}/${d._id}/reject`,               { reason: "Blurred" }, ["super_admin", "compliance_training"]],
      ["bulk upload",                  "post",   () => `${V1}/bulk-upload`,                           { documents: [{ clinicianId: "x", catalogueId: "x" }] }, ["super_admin", "compliance_training"]],
      ["preview a bulk upload",        "post",   () => `${V1}/bulk-upload/preview`,                   { documents: [] }, ["super_admin", "compliance_training"]],
      ["see the chase list",           "get",    () => `${V1}/chase-list`,                            undefined, ["super_admin", "compliance_training"]],
      ["assign document groups",       "put",    () => `${V1}/clinicians/${own}/groups`,              { groupIds: [] }, ["super_admin", "compliance_training"]],
      ["ask for a file link",          "post",   (d) => `${docs(own)}/${d._id}/file-link`,            {},        ["super_admin", "compliance_training", "clinician"]],
      ["add a certificate",            "post",   (d) => `${docs(own)}/${d._id}/certificates`,         { name: "Fire" }, ["super_admin", "compliance_training", "clinician"]],
      ["delete a document",            "delete", (d) => `${docs(own)}/${d._id}`,                      undefined, ["super_admin"]],
    ];

    it.each(cases)("%s", async (_what, method, url, body, allowed) => {
      for (const role of ROLES) {
        const res = await as(role, method, url(await addDoc(own))).send(body);
        // An allowed request may still be answered 400 or 404 for its content; only a refusal is 403.
        expect([role, res.status === 403]).toEqual([role, !allowed.includes(role)]);
        expect(res.status).toBeLessThan(500);
      }
    });

    it("a role that section 4 does not name is refused, and a request with no session", async () => {
      const req: any = { method: "GET", originalUrl: docs(own), headers: {}, params: { id: own }, user: { _id: uid.workforce, role: "receptionist" } };
      const res: any = { locals: {}, status(code: number) { this.code = code; return this; }, json() { return this; } };
      await requireComplianceRecord(req, res, () => { throw new Error("let through"); });
      expect(res.code).toBe(403);
      for (const guard of [COMPLIANCE_STAFF, COMPLIANCE_MANAGERS, COMPLIANCE_RECORD_ROLES, COMPLIANCE_FILE_ROLES].map((roles) => allowRoles(...roles))) {
        res.code = 0;
        guard(req, res, () => { throw new Error("let through"); });
        expect(res.code).toBe(403);
      }
      expect((await request(app).get(docs(own))).status).toBe(401);
    });

    it("the old paths are gone", async () => {
      for (const url of ["/api/compliance/documents", "/api/compliance/groups", `/api/clinicians/${own}/compliance`, `/api/clinicians/${own}/compliance-groups`]) {
        expect((await as("super_admin", "get", url)).status).toBe(404);
      }
    });

    it("a refusal leaves an audit entry: ops_manager and the catalogue, another's staff, a clinician and another's documents", async () => {
      const count = async (userId: string) => prisma.auditLog.count({ where: { userId, action: { in: ["ACCESS_DENIED", "CLINICIAN_IDOR_ATTEMPT"] } } as any });
      for (const [role, method, url] of [["ops_manager", "post", `${V1}/catalogue`], ["ops_manager", "get", docs(other)], ["clinician", "get", docs(other)]] as const) {
        const before = await count(uid[role]);
        expect((await as(role, method, url).send(method === "post" ? { name: "Not allowed" } : undefined)).status).toBe(403);
        await new Promise((r) => setTimeout(r, 100)); // the role check logs without waiting
        expect(await count(uid[role])).toBeGreaterThan(before);
      }
    });

    it("the list has only an ops_manager's own staff, and all clinicians for workforce", async () => {
      const ops = (await as("ops_manager", "get", `${V1}/clinicians`)).body.clinicians;
      expect(ops.map((c: any) => c._id)).toEqual([own]);
      const all = (await as("workforce", "get", `${V1}/clinicians`)).body.clinicians.map((c: any) => c._id);
      expect(all).toEqual(expect.arrayContaining([own, other]));
      const filtered = (await as("workforce", "get", `${V1}/clinicians?clinicianType=technician&opsManager=${uid.super_admin}`)).body.clinicians;
      expect(filtered.map((c: any) => c._id)).toEqual([other]);
    });
  });

  describe("what each role is sent", () => {
    it("status and expiry only for the read-only roles; never where the file is stored", async () => {
      const doc = await upload("super_admin", own, "Passport");
      await (ClinicianComplianceDoc as any).findByIdAndUpdate(doc._id, { status: "rejected", rejectReason: "Page missing", notes: "internal", expiryDate: "2027-05-01" });
      const seen = async (role: string) => (await as(role, "get", docs(own))).body.docs.find((d: any) => d._id === doc._id);
      for (const role of ["ops_manager", "workforce", "director"]) {
        const view = await seen(role);
        expect(view).toMatchObject({ docName: "Passport", status: "rejected", expiryDate: "2027-05-01" });
        for (const field of ["fileName", "rejectReason", "notes", "hasFile", "uploadedBy"]) expect(view).not.toHaveProperty(field);
      }
      expect(await seen("clinician")).toMatchObject({ status: "rejected", rejectReason: "Page missing", hasFile: true, fileName: "my cert.pdf" });
      expect(await seen("clinician")).not.toHaveProperty("notes");
      expect(await seen("compliance_training")).toMatchObject({ notes: "internal", uploadedBy: uid.super_admin });
      for (const role of ROLES.filter((r) => r !== "finance")) {
        const text = JSON.stringify((await as(role, "get", docs(own))).body) + JSON.stringify((await as(role, "get", `${V1}/clinicians/${own}/groups`)).body);
        for (const secret of ["fileUrl", "storagePath", "/uploads/"]) expect(text).not.toContain(secret);
      }
    });

    it("the document groups show the state of a document, and its file only to those who may open it", async () => {
      const catalogue = (await as("super_admin", "get", `${V1}/catalogue`)).body.docs;
      const passport = catalogue.find((d: any) => d.name === "Passport");
      const group = (await as("compliance_training", "post", `${V1}/groups`).send({ name: "Identity", documents: [passport._id] })).body.group;
      expect((await as("compliance_training", "put", `${V1}/clinicians/${own}/groups`).send({ groupIds: [group._id] })).status).toBe(200);
      const first = async (role: string) => (await as(role, "get", `${V1}/clinicians/${own}/groups`)).body.groups[0].docs[0];
      expect(await first("clinician")).toMatchObject({ name: "Passport", hasFile: true });
      expect(await first("director")).not.toHaveProperty("hasFile");
      expect(await first("director")).not.toHaveProperty("fileName");
    });
  });

  describe("opening a file (CMP 11)", () => {
    const link = async (role: string, id: string, body: any = {}) => (await as(role, "post", `${docs(own)}/${id}/file-link`).send(body)).body.url;

    it("opens for the clinician, compliance_training and super_admin; each opening is logged with user and time", async () => {
      const doc = await upload("clinician", own);
      const from = Date.now();
      for (const role of ["clinician", "compliance_training", "super_admin"]) {
        const res = await as(role, "get", `/api${await link(role, doc._id)}`).buffer(true).parse((r, done) => {
          const parts: Buffer[] = []; r.on("data", (p) => parts.push(p)); r.on("end", () => done(null, Buffer.concat(parts)));
        });
        expect(res.status).toBe(200);
        expect(res.body.equals(PDF)).toBe(true);
        expect(res.headers).toMatchObject({ "content-type": "application/pdf", "x-content-type-options": "nosniff", "cache-control": "private, no-store" });
        expect(res.headers["content-disposition"]).toMatch(/^inline; filename="my_cert.pdf"/);
      }
      const log = await openings(doc._id);
      expect(log.map((l) => l.user_id)).toEqual([uid.clinician, uid.compliance_training, uid.super_admin]);
      expect(log[0]).toMatchObject({ clinician_id: own, doc_name: "DBS", file_name: "my cert.pdf", action: "open" });
      expect(new Date(log[0].accessed_at).getTime()).toBeGreaterThanOrEqual(from - 1000);
      await as("super_admin", "get", `/api${await link("super_admin", doc._id, { download: true })}`);
      expect((await openings(doc._id)).at(-1).action).toBe("download");
    });

    it("asking for a link is not an opening, and one that finds no file is not logged", async () => {
      const doc = await upload("clinician", own);
      const url = await link("clinician", doc._id);
      expect(await openings(doc._id)).toHaveLength(0);
      fs.unlinkSync(path.join(UPLOADS_DIR, (await stored(doc._id)).storagePath));
      expect((await as("clinician", "get", `/api${url}`)).status).toBe(404);
      expect(await openings(doc._id)).toHaveLength(0);
      const empty = await addDoc(own);
      expect((await as("clinician", "post", `${docs(own)}/${empty._id}/file-link`)).status).toBe(404);
    });

    it("a link stops working, belongs to one user, and cannot be made up", async () => {
      const doc = await upload("clinician", own);
      const res = await as("clinician", "post", `${docs(own)}/${doc._id}/file-link`);
      expect(res.body.expiresInSeconds).toBe(120);
      expect((await as("compliance_training", "get", `/api${res.body.url}`)).status).toBe(403);
      expect((await request(app).get(`/api${res.body.url}`)).status).toBe(401);
      const expired = signFileLink({ userId: uid.clinician, documentId: doc._id }, -1);
      expect((await as("clinician", "get", `${V1}/files/${expired}`)).body.code).toBe("LINK_EXPIRED");
      expect((await as("clinician", "get", `${V1}/files/${tok.clinician}`)).status).toBe(403); // a session token is not a link
      expect((await request(app).get(docs(own)).set("Authorization", `Bearer ${res.body.url.split("/").pop()}`)).status).toBe(401); // nor the reverse
      expect(await openings(doc._id)).toHaveLength(0);
    });

    it("a genuine link does not open what the user may no longer open", async () => {
      const doc = await upload("super_admin", other);
      const forged = signFileLink({ userId: uid.clinician, documentId: doc._id });
      expect((await as("clinician", "get", `${V1}/files/${forged}`)).status).toBe(403);
      const ops = signFileLink({ userId: uid.ops_manager, documentId: doc._id });
      expect((await as("ops_manager", "get", `${V1}/files/${ops}`)).status).toBe(403);
      expect(await openings(doc._id)).toHaveLength(0);
    });

    it("the static /uploads address of a compliance file is refused to everyone, in any spelling", async () => {
      const doc = await upload("clinician", own);
      const file = (await stored(doc._id)).storagePath as string;
      expect(file).toMatch(/^compliance\//);
      for (const role of ROLES) expect((await as(role, "get", `/uploads/${file}`)).status).toBe(403);
      for (const spelling of [file.replace("compliance", "COMPLIANCE"), file.replace("/", "//"), `./${file}`, file.replace("compliance", "compliance.")]) {
        expect([403, 404]).toContain((await as("director", "get", `/uploads/${spelling}`)).status);
      }
    });

    it("a compliance file from before the folder existed is refused too; other uploads still open", async () => {
      const [mine, client] = [`old-${Date.now()}.pdf`, `client-${Date.now()}.pdf`];
      for (const name of [mine, client]) fs.writeFileSync(path.join(UPLOADS_DIR, name), PDF);
      try {
        const doc = await addDoc(own, { fileUrl: `http://localhost:5000/uploads/${mine}`, fileName: "old.pdf" });
        expect((await as("director", "get", `/uploads/${mine}`)).status).toBe(403);
        expect((await as("director", "get", `/uploads/${client}`)).status).toBe(200);
        expect((await as("clinician", "get", `/api${await link("clinician", doc._id)}`)).status).toBe(200);
      } finally {
        for (const name of [mine, client]) fs.unlinkSync(path.join(UPLOADS_DIR, name));
      }
    });

    it("a record cannot be pointed at someone else's file", async () => {
      const theirs = await stored((await upload("super_admin", other))._id);
      const attempt = (role: string) => as(role, "patch", `${docs(own)}/new`).send({ docName: "DBS", fileUrl: theirs.fileUrl });
      expect((await attempt("clinician")).status).toBe(400);
      expect((await attempt("compliance_training")).body.message).toMatch(/another clinician/);
      const passport = (await as("super_admin", "get", `${V1}/catalogue`)).body.docs.find((d: any) => d.name === "Passport");
      const bulk = await as("compliance_training", "post", `${V1}/bulk-upload`)
        .send({ documents: [{ clinicianId: own, catalogueId: passport._id, fileName: "passport.pdf", fileUrl: theirs.fileUrl }] });
      expect(bulk.status).toBe(400);
      expect(bulk.body.rows[0].problem).toMatch(/another clinician/);
    });
  });

  describe("review, delete and certificates", () => {
    it("the audit entries of approve and reject have the values before and after", async () => {
      const doc = await upload("clinician", own);
      expect((await as("compliance_training", "post", `${docs(own)}/${doc._id}/approve`).send({ version: await versionOf(doc._id) })).body.doc).toMatchObject({ status: "approved", approvedBy: uid.compliance_training });
      const wrong = await upload("clinician", own, "Passport");
      expect((await as("compliance_training", "post", `${docs(own)}/${wrong._id}/reject`).send({ version: await versionOf(wrong._id), reason: "Wrong name" })).body.doc)
        .toMatchObject({ status: "rejected", rejectReason: "Wrong name", approvedBy: null });
      expect((await audits("APPROVE_CLINICIAN_COMPLIANCE_DOC", doc._id))[0]).toMatchObject({ before: { status: "uploaded" }, after: { status: "approved" } });
      expect((await audits("REJECT_CLINICIAN_COMPLIANCE_DOC", wrong._id))[0]).toMatchObject({ before: { status: "uploaded" }, after: { status: "rejected", rejectReason: "Wrong name" } });
    });

    it("a new file for an approved document is a renewal of its own, which waits for review", async () => {
      const doc = await upload("clinician", own);
      await as("super_admin", "post", `${docs(own)}/${doc._id}/approve`).send({ version: await versionOf(doc._id) });
      const renew = (filename: string) =>
        as("clinician", "patch", `${docs(own)}/${doc._id}`).field("expiryDate", day(800)).attach("file", PDF, { filename, contentType: "application/pdf" });
      const renewal = (await renew("new.pdf")).body.doc;
      expect(renewal).toMatchObject({ status: "uploaded", docName: "DBS" });
      expect(renewal._id).not.toBe(doc._id);
      expect(await stored(renewal._id)).toMatchObject({ approvedBy: null, approvedAt: null, fileName: "new.pdf" });
      expect(await stored(doc._id)).toMatchObject({ status: "approved", fileName: "my cert.pdf" });
      // Another file before the review replaces the one that waits.
      expect((await renew("newer.pdf")).body.doc).toMatchObject({ _id: renewal._id, fileName: "newer.pdf" });
    });

    it("the expiry job expires what was approved; an upload that waits for review stays in the queue", async () => {
      const [up, ok] = [await addDoc(other, { status: "uploaded", expiryDate: day(-2) }), await addDoc(other, { status: "approved", expiryDate: day(-2) })];
      const secret = process.env.CRON_SECRET;
      process.env.CRON_SECRET = "cps_test_cron_secret_32_characters_ok_123";
      try {
        expect((await request(app).post("/api/clinicians/cron/compliance-expiry").set("Authorization", `Bearer ${process.env.CRON_SECRET}`)).status).toBe(200);
      } finally {
        if (secret === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = secret;
      }
      expect(await audits("EXPIRE_CLINICIAN_COMPLIANCE_DOC", up._id)).toEqual([]);
      expect((await stored(up._id)).status).toBe("uploaded");
      const queue = (await as("compliance_training", "get", `${V1}/review-queue`)).body.documents;
      expect(queue.map((d: any) => d.docId)).toContain(up._id);
      expect((await audits("EXPIRE_CLINICIAN_COMPLIANCE_DOC", ok._id))[0]).toMatchObject({ before: { status: "approved" }, after: { status: "expired" } });
    });

    it("super_admin deletes a document with its file; the audit entry keeps what it was", async () => {
      const doc = await upload("clinician", own, "Indemnity");
      const file = path.join(UPLOADS_DIR, (await stored(doc._id)).storagePath);
      expect(fs.existsSync(file)).toBe(true);
      expect((await as("super_admin", "delete", `${docs(own)}/${doc._id}`)).status).toBe(200);
      expect(await stored(doc._id)).toBeNull();
      expect(fs.existsSync(file)).toBe(false);
      expect((await audits("DELETE_CLINICIAN_COMPLIANCE_DOC", doc._id))[0].before).toMatchObject({ docName: "Indemnity", status: "uploaded" });
    });

    it("certificates: several under one document, each with its own expiry, review and file", async () => {
      const doc = await addDoc(own, { docName: "Mandatory Training" });
      const url = `${docs(own)}/${doc._id}/certificates`;
      const add = (name: string, expiryDate: string) =>
        as("clinician", "post", url).field("name", name).field("expiryDate", expiryDate).attach("file", PDF, { filename: `${name}.pdf`, contentType: "application/pdf" });
      const fire = (await add("Fire", "2027-05-01")).body.certificate;
      expect((await add("Safeguarding", "2027-02-01")).status).toBe(201);
      expect(fire).toMatchObject({ name: "Fire", status: "uploaded", expiryDate: "2027-05-01", hasFile: true });
      expect((await as("clinician", "post", url).send({ name: "No file" })).status).toBe(400);
      expect((await as("ops_manager", "get", url)).body.certificates[0]).not.toHaveProperty("fileName");

      expect((await as("ops_manager", "post", `${url}/${fire._id}/approve`)).status).toBe(403);
      expect((await as("compliance_training", "post", `${url}/${fire._id}/approve`).send({ version: await versionOf(doc._id, fire._id) })).body.certificate.status).toBe("approved");
      expect((await as("clinician", "patch", `${url}/${fire._id}`).send({ expiryDate: "2030-01-01" })).body.certificate.status).toBe("uploaded"); // changed, so reviewed again
      expect((await as("compliance_training", "post", `${url}/${fire._id}/reject`).send({ version: await versionOf(doc._id, fire._id), reason: "Old" })).body.certificate).toMatchObject({ status: "rejected", rejectReason: "Old" });

      const link = (await as("clinician", "post", `${url}/${fire._id}/file-link`)).body.url;
      expect((await as("clinician", "get", `/api${link}`)).status).toBe(200);
      expect((await openings(doc._id))[0]).toMatchObject({ certificate_id: fire._id, doc_name: "Mandatory Training: Fire" });

      const stray = await addDoc(own);
      expect((await as("super_admin", "post", `${docs(own)}/${stray._id}/certificates/${fire._id}/approve`).send({ version: "any" })).status).toBe(404);
      expect((await as("compliance_training", "delete", `${url}/${fire._id}`)).status).toBe(403);
      expect((await as("super_admin", "delete", `${url}/${fire._id}`)).status).toBe(200);
      expect(await (ComplianceCertificate as any).findById(fire._id).lean()).toBeNull();
      expect((await audits("UPDATE_COMPLIANCE_CERTIFICATE", fire._id))[0]).toMatchObject({ before: { status: "approved", expiryDate: "2027-05-01" }, after: { status: "uploaded", expiryDate: "2030-01-01" } });
      for (const action of ["CREATE", "APPROVE", "REJECT", "DELETE"]) expect(await audits(`${action}_COMPLIANCE_CERTIFICATE`, fire._id)).toHaveLength(1);
    });
  });

  it("catalogue and groups: create, update and delete are audited with before and after", async () => {
    const created = (await as("compliance_training", "post", `${V1}/catalogue`).send({ name: "Audit Doc", notes: "one" })).body.doc;
    const group = (await as("ops_manager", "post", `${V1}/groups`).send({ name: "Audit Group", applicableEntityTypes: ["PCN"], documents: [created._id] })).body.group;
    await as("compliance_training", "put", `${V1}/catalogue/${created._id}`).send({ notes: "two" });
    await as("ops_manager", "put", `${V1}/groups/${group._id}`).send({ notes: "changed" });
    const copy = await as("ops_manager", "post", `${V1}/groups/${group._id}/duplicate`).send({ name: "Audit Group copy" });
    expect(copy.status).toBe(201);
    await as("super_admin", "delete", `${V1}/catalogue/${created._id}`);
    await as("super_admin", "delete", `${V1}/groups/${group._id}`);
    expect((await audits("CREATE_COMPLIANCE_DOCUMENT", created._id))[0]).toMatchObject({ before: null, after: { name: "Audit Doc" } });
    expect((await audits("UPDATE_COMPLIANCE_DOCUMENT", created._id))[0]).toMatchObject({ before: { notes: "one" }, after: { notes: "two" } });
    expect((await audits("DELETE_COMPLIANCE_DOCUMENT", created._id))[0]).toMatchObject({ before: { notes: "two" }, after: { detail: expect.stringContaining("Audit Group") } });
    expect((await audits("CREATE_DOCUMENT_GROUP", copy.body.group._id))[0].after).toMatchObject({ name: "Audit Group copy" });
    expect((await audits("UPDATE_DOCUMENT_GROUP", group._id))[0]).toMatchObject({ before: { notes: "" }, after: { notes: "changed" } });
    expect((await audits("DELETE_DOCUMENT_GROUP", group._id))[0].before).toMatchObject({ name: "Audit Group" });
  });

  it("the report: 8 of 10 is 80% with the two missing documents, and the overall percentage", async () => {
    const lead = uid.director; // a filter value nobody else has
    const make = async (fullName: string, valid: number) => {
      const c = (await (Clinician as any).create({ fullName, clinicianType: "IP", opsLead: lead, status: "active" }))._id;
      for (const docName of COMPLIANCE_DOC_TYPES.slice(0, valid)) await addDoc(c, { docName, status: "approved", expiryDate: day(90) });
      return c;
    };
    const eight = await make("Report Eight", 8);
    await addDoc(eight, { docName: COMPLIANCE_DOC_TYPES[8], status: "rejected" });
    await make("Report Full", 10);
    await make("Report New", 0);
    const { body } = await as("compliance_training", "get", `${V1}/report?opsManager=${lead}`);
    expect(body).toMatchObject({ totalClinicians: 3, fullyCompliantCount: 1, notCompliantCount: 2, overallPercentage: 60 });
    expect(body.fullyCompliant[0]).toMatchObject({ fullName: "Report Full", percentage: 100 });
    expect(body.notCompliant[0]).toMatchObject({ fullName: "Report Eight", percentage: 80, valid: 8, required: 10 });
    expect(body.notCompliant[0].shortfalls.map((s: any) => [s.document, s.status])).toEqual([[COMPLIANCE_DOC_TYPES[8], "rejected"], [COMPLIANCE_DOC_TYPES[9], "missing"]]);
    expect(body.notCompliant[1]).toMatchObject({ fullName: "Report New", percentage: 0 });
  });

  it("input that is not valid is answered 400 before anything is read or written (AUTH 14)", async () => {
    const doc = await addDoc(own);
    const bad: Array<["get" | "post" | "put" | "patch", string, any]> = [
      ["get",   `${docs("not-an-id")}`, undefined],
      ["post",  `${docs(own)}/not-an-id/approve`, {}],
      ["post",  `${docs(own)}/${doc._id}/reject`, {}],
      ["patch", `${docs(own)}/${doc._id}`, { expiryDate: "2027-02-31" }],
      ["patch", `${docs(own)}/${doc._id}`, { docName: { $ne: "" } }],
      ["post",  `${docs(own)}/${doc._id}/file-link`, { download: "yes" }],
      ["post",  `${V1}/bulk-upload`, { documents: [] }],
      ["put",   `${V1}/clinicians/${own}/groups`, { groupIds: "all" }],
      ["post",  `${V1}/catalogue`, { name: "" }],
      ["get",   `${V1}/catalogue?active=maybe`, undefined],
      ["get",   `${V1}/clinicians?opsManager=me`, undefined],
    ];
    for (const [method, url, body] of bad) expect([url, (await as("super_admin", method, url).send(body)).body.code]).toEqual([url, "VALIDATION_ERROR"]);
    const exe = await as("clinician", "patch", `${docs(own)}/new`).attach("file", Buffer.from("MZ\x00\x01"), { filename: "x.exe", contentType: "application/x-msdownload" });
    expect(exe.status).toBe(400);
    expect(await stored(doc._id)).toMatchObject({ docName: "DBS", status: "uploaded", expiryDate: null });
  });
});
