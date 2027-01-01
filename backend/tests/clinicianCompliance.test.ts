import dotenv from "dotenv";
dotenv.config();
import { jest } from "@jest/globals";
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";
import Clinician from "../models/Clinician.js";
import ClinicianComplianceDoc from "../models/ClinicianComplianceDoc.js";
import { emailServiceDelegate } from "../utils/sendEmail.js";
import {
  computeCompliancePercentage,
  recalcCompliancePercentage,
} from "../lib/clinicianCompliance.js";

/**
 * Module 03 / Step 4 — compliance tracking (CLN 04): %-formula (expired = missing,
 * empty = full), live recalc, scheduled expiry + reminders, RBAC.
 * cps_test only.
 */

const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD required");
const bearer = (t: string) => `Bearer ${t}`;
const idOf = (e: any) => String(e?._id ?? e?.id ?? "");
const login = (email: string) => request(app).post("/api/auth/login").send({ email, password: testPassword });
const daysFromNow = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();

describe("Module 03 / Step 4 — compliance", () => {
  const origCron = process.env.CRON_SECRET;
  const CRON = "cps_test_cron_secret_32_characters_ok_123";
  let sa = "", comp = "", clin = "", clinOtherId = "", clinOwnId = "";

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.TEST_DATABASE_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || "postgresql://postgres@localhost:5432/cps_test?schema=public";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    await setupTestDb();
    process.env.CRON_SECRET = CRON;

    sa   = (await login("superadmin@coreprescribing.co.uk")).body.token;
    comp = (await login("training@coreprescribing.co.uk")).body.token;      // compliance_training
    clin = (await login("clinician@coreprescribing.co.uk")).body.token;
    clinOtherId = idOf(await (Clinician as any).create({ fullName: "Other Clin", clinicianType: "ip" }));
    // A clinician record linked to the clinician login (for the self-upload RBAC tests).
    const clinUser = await prisma.user.findFirst({ where: { email: "clinician@coreprescribing.co.uk" } });
    clinOwnId = idOf(await (Clinician as any).create({ fullName: "Self Clin", clinicianType: "ip", user: clinUser!.id }));
  });

  afterAll(async () => { process.env.CRON_SECRET = origCron; await prisma.$disconnect(); });

  // §10 pt4 (review #2/#3): % is computed against the REQUIRED doc-type set (10 types),
  // NOT merely the rows that exist. A single approved doc can never read as 100%.
  it("CLN 04 (review #2): % is against the required set — one approved required doc is NOT 100%", async () => {
    const c = idOf(await (Clinician as any).create({ fullName: "Pct Clin", clinicianType: "pharmacist" }));
    await (ClinicianComplianceDoc as any).create({ clinician: c, docName: "DBS", mandatory: true, status: "approved", expiryDate: daysFromNow(90) });
    expect(await computeCompliancePercentage(c)).toBe(10);   // 1 of 10 required types
    await (ClinicianComplianceDoc as any).create({ clinician: c, docName: "Indemnity", mandatory: true, status: "approved", expiryDate: daysFromNow(90) });
    expect(await computeCompliancePercentage(c)).toBe(20);   // 2 of 10
    expect(await computeCompliancePercentage(c)).toBeLessThan(100); // missing required → < 100%
  });

  it("CLN 04: an approved-but-EXPIRED required doc counts as MISSING (stays in denominator) → 0%", async () => {
    const c = idOf(await (Clinician as any).create({ fullName: "Exp Pct", clinicianType: "ip" }));
    await (ClinicianComplianceDoc as any).create({ clinician: c, docName: "DBS", mandatory: true, status: "approved", expiryDate: daysFromNow(-1) });
    expect(await computeCompliancePercentage(c)).toBe(0);
  });

  it("CLN 04 (review #3): a REJECTED required doc counts against the % (no longer excluded)", async () => {
    const c = idOf(await (Clinician as any).create({ fullName: "Rej Pct", clinicianType: "ip" }));
    await (ClinicianComplianceDoc as any).create({ clinician: c, docName: "DBS", mandatory: true, status: "approved", expiryDate: daysFromNow(90) });
    await (ClinicianComplianceDoc as any).create({ clinician: c, docName: "GPhC", mandatory: true, status: "rejected" });
    // DBS satisfied (1 of 10); the rejected GPhC is not satisfied and stays in the denominator.
    expect(await computeCompliancePercentage(c)).toBe(10);
  });

  it("empty/new clinician (no docs) reads as 0% (pending), not 100% — flagged default", async () => {
    const c = idOf(await (Clinician as any).create({ fullName: "Empty Clin", clinicianType: "ip" }));
    expect(await computeCompliancePercentage(c)).toBe(0);
  });

  it("recalc stores the live % on the clinician record", async () => {
    const c = idOf(await (Clinician as any).create({ fullName: "Recalc Clin", clinicianType: "technician" }));
    await (ClinicianComplianceDoc as any).create({ clinician: c, docName: "DBS", mandatory: true, status: "approved", expiryDate: daysFromNow(30) });
    const pct = await recalcCompliancePercentage(c);
    expect(pct).toBe(10);   // 1 of 10 required types
    const saved: any = await (Clinician as any).findById(c).lean();
    expect(saved.compliancePercentage).toBe(10);
  });

  it("review #1: a clinician cannot self-approve, flip mandatory, or set uploadedBy via upsert", async () => {
    const res = await request(app)
      .patch(`/api/v1/compliance/clinicians/${clinOwnId}/documents/new`)
      .set("Authorization", bearer(clin))
      .send({ docName: "DBS", docKey: "dbs", status: "approved", mandatory: false, uploadedBy: "attacker", expiryDate: daysFromNow(365) });
    expect(res.status).toBe(200);
    expect(res.body.doc.status).not.toBe("approved");          // never approved via upsert
    expect(res.body.doc.mandatory).toBe(true);                 // clinician cannot flip mandatory
    const stored: any = await (ClinicianComplianceDoc as any).findById(idOf(res.body.doc)).lean();
    expect(stored.uploadedBy).not.toBe("attacker");            // uploadedBy forced to self
    expect(stored.expiryDate).toBe(daysFromNow(365).slice(0, 10)); // the clinician enters the date, the reviewer confirms it (CMP 02)
    const clinRec: any = await (Clinician as any).findById(clinOwnId).lean();
    expect(Number(clinRec.compliancePercentage)).toBeLessThan(100); // self-upload can't reach 100%
  });

  it("review (F2): renaming an APPROVED doc resets its approval (re-review required)", async () => {
    const doc: any = await (ClinicianComplianceDoc as any).create({
      clinician: clinOwnId, docName: "DBS", docKey: "dbs", status: "approved",
      approvedBy: "some-admin", approvedAt: new Date().toISOString(),
      fileUrl: "http://localhost:5000/uploads/own-dbs.pdf", mandatory: true, expiryDate: daysFromNow(365),
    });
    const res = await request(app)
      .patch(`/api/v1/compliance/clinicians/${clinOwnId}/documents/${idOf(doc)}`)
      .set("Authorization", bearer(clin))
      .send({ docName: "NDA", docKey: "nda" });   // rename into another required type
    expect(res.status).toBe(200);
    expect(res.body.doc.status).toBe("uploaded");            // approval reset, pending re-review
    expect((await (ClinicianComplianceDoc as any).findById(idOf(doc)).lean()).approvedBy).toBeNull(); // approver cleared
  });

  it("review (F2 dedup): one physical doc cannot satisfy two required types", async () => {
    const c = idOf(await (Clinician as any).create({ fullName: "Dedup Clin", clinicianType: "ip" }));
    // A single document whose name matches one required type (DBS) and whose key matches
    // another (NDA). It must count ONCE, not twice.
    await (ClinicianComplianceDoc as any).create({
      clinician: c, docName: "DBS", docKey: "NDA", status: "approved", expiryDate: daysFromNow(90), mandatory: true,
    });
    expect(await computeCompliancePercentage(c)).toBe(10);   // 1 of 10, not 20
  });

  it("review (F3): an arbitrary external fileUrl is rejected (400), not recorded as uploaded", async () => {
    const res = await request(app)
      .patch(`/api/v1/compliance/clinicians/${clinOwnId}/documents/new`)
      .set("Authorization", bearer(clin))
      .send({ docName: "Passport", fileUrl: "https://evil.example.com/steal.pdf" });
    expect(res.status).toBe(400);
  });

  it("CLN 04: scheduled expiry cron marks expired, recalcs %, and raises reminders at an agreed point", async () => {
    const c = idOf(await (Clinician as any).create({ fullName: "Expiry Clin", clinicianType: "ip", email: "expiry.clin@example.test" }));
    await (ClinicianComplianceDoc as any).create({ clinician: c, docName: "DBS", mandatory: true, status: "approved", expiryDate: daysFromNow(-1) }); // expired
    await (ClinicianComplianceDoc as any).create({ clinician: c, docName: "Indemnity", mandatory: true, status: "approved", expiryDate: daysFromNow(7) }); // reminder point

    const mail = jest.spyOn(emailServiceDelegate, "sendComplianceReminderEmail").mockImplementation(async () => {});
    const res = await request(app).post("/api/clinicians/cron/compliance-expiry").set("Authorization", `Bearer ${CRON}`);
    const sent = mail.mock.calls.map(([m]) => m).filter((m) => m.clinicianId === c).map((m) => [m.document, m.daysLeft]);
    mail.mockRestore();
    expect(res.status).toBe(200);
    expect(sent.sort()).toEqual([["DBS", -1], ["Indemnity", 7]]);
    expect(res.body.success).toBe(true);
    expect(res.body.expired).toBeGreaterThanOrEqual(1);
    expect(res.body.reminders.sent).toBeGreaterThanOrEqual(2);

    const docs = await (ClinicianComplianceDoc as any).find({ clinician: c }).lean();
    const dbs = docs.find((d: any) => d.docName === "DBS");
    expect(dbs.status).toBe("expired");

    // Review #6 (AUTH 09): the system expiry run writes before/after audit entries.
    const expireAudit = await prisma.auditLog.findFirst({
      where: { action: "EXPIRE_CLINICIAN_COMPLIANCE_DOC" },
      orderBy: { createdAt: "desc" },
    });
    expect(expireAudit).toBeTruthy();
    expect(expireAudit?.before).toBeTruthy();
    expect(expireAudit?.after).toBeTruthy();
    const recalcAudit = await prisma.auditLog.findFirst({
      where: { action: "RECALC_COMPLIANCE_PERCENTAGE" },
      orderBy: { createdAt: "desc" },
    });
    expect(recalcAudit).toBeTruthy();
    expect(recalcAudit?.after).toBeTruthy();
  });

  it("cron without the secret is rejected (401)", async () => {
    expect((await request(app).post("/api/clinicians/cron/compliance-expiry")).status).toBe(401);
  });

  it("RBAC: a clinician cannot read another clinician's compliance (403); bulk upload is refused to a clinician (403)", async () => {
    expect((await request(app).get(`/api/v1/compliance/clinicians/${clinOtherId}/documents`).set("Authorization", bearer(clin))).status).toBe(403);
    const bulk = await request(app).post("/api/v1/compliance/bulk-upload").set("Authorization", bearer(clin))
      .send({ documents: [{ clinicianId: clinOtherId, catalogueId: clinOtherId, fileName: "dbs.pdf" }] });
    expect(bulk.status).toBe(403);
  });
});
