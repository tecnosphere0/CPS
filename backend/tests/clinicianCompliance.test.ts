import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";
import Clinician from "../models/Clinician.js";
import ClinicianComplianceDoc from "../models/ClinicianComplianceDoc.js";
import {
  computeCompliancePercentage,
  recalcCompliancePercentage,
} from "../lib/clinicianCompliance.js";

/**
 * Module 03 / Step 4 — compliance tracking (CLN 04): %-formula (expired = missing,
 * empty = full), live recalc, bulk upload linkage, scheduled expiry + reminders, RBAC.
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
  let sa = "", comp = "", clin = "", clinOtherId = "";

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
  });

  afterAll(async () => { process.env.CRON_SECRET = origCron; await prisma.$disconnect(); });

  it("CLN 04: % = approved/total mandatory; an EXPIRED approved doc counts as missing", async () => {
    const c = idOf(await (Clinician as any).create({ fullName: "Pct Clin", clinicianType: "pharmacist" }));
    await (ClinicianComplianceDoc as any).create({ clinician: c, docName: "DBS", mandatory: true, status: "approved", expiryDate: daysFromNow(90) });
    await (ClinicianComplianceDoc as any).create({ clinician: c, docName: "Indemnity", mandatory: true, status: "missing" });
    expect(await computeCompliancePercentage(c)).toBe(50);

    // an approved-but-expired doc is NOT counted
    await (ClinicianComplianceDoc as any).create({ clinician: c, docName: "GPhC", mandatory: true, status: "approved", expiryDate: daysFromNow(-1) });
    expect(await computeCompliancePercentage(c)).toBe(33); // 1 approved of 3 mandatory
  });

  it("empty/new clinician (no mandatory docs) reads as 0% (pending), not 100% — flagged default", async () => {
    const c = idOf(await (Clinician as any).create({ fullName: "Empty Clin", clinicianType: "ip" }));
    expect(await computeCompliancePercentage(c)).toBe(0);
  });

  it("recalc stores the live % on the clinician record", async () => {
    const c = idOf(await (Clinician as any).create({ fullName: "Recalc Clin", clinicianType: "technician" }));
    await (ClinicianComplianceDoc as any).create({ clinician: c, docName: "DBS", mandatory: true, status: "approved", expiryDate: daysFromNow(30) });
    const pct = await recalcCompliancePercentage(c);
    expect(pct).toBe(100);
    const saved: any = await (Clinician as any).findById(c).lean();
    expect(saved.compliancePercentage).toBe(100);
  });

  it("CLN 04: compliance_training bulk upload links each doc to the correct clinician", async () => {
    const a = idOf(await (Clinician as any).create({ fullName: "Bulk A", clinicianType: "ip" }));
    const b = idOf(await (Clinician as any).create({ fullName: "Bulk B", clinicianType: "pharmacist" }));
    const res = await request(app).post("/api/clinicians/compliance/bulk").set("Authorization", bearer(comp)).send({
      documents: [
        { clinicianId: a, docName: "DBS", fileUrl: "http://localhost:5000/uploads/a-dbs.pdf", expiryDate: daysFromNow(365) },
        { clinicianId: b, docName: "Indemnity", fileUrl: "http://localhost:5000/uploads/b-ind.pdf" },
      ],
    });
    expect(res.status).toBe(201);
    expect(res.body.saved).toBe(2);
    expect((await (ClinicianComplianceDoc as any).find({ clinician: a }).lean())[0].docName).toBe("DBS");
    expect((await (ClinicianComplianceDoc as any).find({ clinician: b }).lean())[0].docName).toBe("Indemnity");
  });

  it("CLN 04: scheduled expiry cron marks expired, recalcs %, and raises reminders at an agreed point", async () => {
    const c = idOf(await (Clinician as any).create({ fullName: "Expiry Clin", clinicianType: "ip" }));
    await (ClinicianComplianceDoc as any).create({ clinician: c, docName: "DBS", mandatory: true, status: "approved", expiryDate: daysFromNow(-1) }); // expired
    await (ClinicianComplianceDoc as any).create({ clinician: c, docName: "Indemnity", mandatory: true, status: "approved", expiryDate: daysFromNow(7) }); // reminder point

    const res = await request(app).post("/api/clinicians/cron/compliance-expiry").set("Authorization", `Bearer ${CRON}`);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.expired).toBeGreaterThanOrEqual(1);
    expect(res.body.reminders).toBeGreaterThanOrEqual(1);

    const docs = await (ClinicianComplianceDoc as any).find({ clinician: c }).lean();
    const dbs = docs.find((d: any) => d.docName === "DBS");
    expect(dbs.status).toBe("expired");
  });

  it("cron without the secret is rejected (401)", async () => {
    expect((await request(app).post("/api/clinicians/cron/compliance-expiry")).status).toBe(401);
  });

  it("RBAC: a clinician cannot read another clinician's compliance (403); bulk upload is refused to a clinician (403)", async () => {
    expect((await request(app).get(`/api/clinicians/${clinOtherId}/compliance`).set("Authorization", bearer(clin))).status).toBe(403);
    const bulk = await request(app).post("/api/clinicians/compliance/bulk").set("Authorization", bearer(clin))
      .send({ documents: [{ clinicianId: clinOtherId, docName: "DBS" }] });
    expect(bulk.status).toBe(403);
  });
});
