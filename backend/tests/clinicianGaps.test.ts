import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";
import Clinician from "../models/Clinician.js";
import ClinicianClientHistory from "../models/ClinicianClientHistory.js";
import RestrictedClinician from "../models/RestrictedClinician.js";
import { deriveIsRestricted } from "../lib/clinicianRestriction.js";

/**
 * Module 03 / Step 6 — §8 gap closers: CLN 02 Basic-Info reminder, CLN 01 leaver
 * (profile+history kept, access refused), CLN 12 remove last restriction. cps_test only.
 */

const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD required");
const bearer = (t: string) => `Bearer ${t}`;
const idOf = (e: any) => String(e?._id ?? e?.id ?? "");
const login = (email: string) => request(app).post("/api/auth/login").send({ email, password: testPassword });

describe("Module 03 / Step 6 — §8 gap closers", () => {
  const origCron = process.env.CRON_SECRET;
  const CRON = "cps_test_cron_secret_32_characters_ok_123";
  let sa = "";

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.TEST_DATABASE_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || "postgresql://postgres@localhost:5432/cps_test?schema=public";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    await setupTestDb();
    process.env.CRON_SECRET = CRON;
    sa = (await login("superadmin@coreprescribing.co.uk")).body.token;
  });

  afterAll(async () => { process.env.CRON_SECRET = origCron; await prisma.$disconnect(); });

  it("CLN 02: a clinician with an empty required Basic-Info field is reminded until it is filled", async () => {
    // fullName + clinicianType set, gphcNumber empty -> should be flagged
    const c = idOf(await (Clinician as any).create({ fullName: "Missing GPhC", clinicianType: "ip" }));

    let res = await request(app).post("/api/clinicians/cron/basic-info-reminders").set("Authorization", `Bearer ${CRON}`);
    expect(res.status).toBe(200);
    let mine = (res.body.items || []).find((r: any) => r.clinicianId === c);
    expect(mine).toBeTruthy();
    expect(mine.missing).toContain("gphcNumber");
    expect(res.body.recipients).toBeTruthy();

    // fill it -> no longer reminded
    await (Clinician as any).findByIdAndUpdate(c, { gphcNumber: "2099999" });
    res = await request(app).post("/api/clinicians/cron/basic-info-reminders").set("Authorization", `Bearer ${CRON}`);
    mine = (res.body.items || []).find((r: any) => r.clinicianId === c);
    expect(mine).toBeFalsy();
  });

  it("CLN 02: the reminder cron requires the secret (401)", async () => {
    expect((await request(app).post("/api/clinicians/cron/basic-info-reminders")).status).toBe(401);
  });

  it("CLN 02: a GPhC renewal date near/at expiry triggers an alert; a far-future date does not", async () => {
    const days = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
    const expired = idOf(await (Clinician as any).create({ fullName: "GPhC Expired", clinicianType: "ip", gphcNumber: "2022222", gphcExpiry: days(-1) }));
    const soon    = idOf(await (Clinician as any).create({ fullName: "GPhC Soon",    clinicianType: "ip", gphcNumber: "2033333", gphcExpiry: days(7) }));
    const safe    = idOf(await (Clinician as any).create({ fullName: "GPhC Safe",    clinicianType: "ip", gphcNumber: "2044444", gphcExpiry: days(200) }));

    const res = await request(app).post("/api/clinicians/cron/basic-info-reminders").set("Authorization", `Bearer ${CRON}`);
    expect(res.status).toBe(200);
    const ids = (res.body.gphcItems || []).map((g: any) => g.clinicianId);
    expect(ids).toContain(expired);
    expect(ids).toContain(soon);          // daysUntil 7 is an agreed reminder point
    expect(ids).not.toContain(safe);
    const exp = (res.body.gphcItems || []).find((g: any) => g.clinicianId === expired);
    expect(exp.expired).toBe(true);
  });

  it("CLN 01: deactivating a clinician leaver keeps profile + history but refuses access", async () => {
    const clinToken = (await login("clinician@coreprescribing.co.uk")).body.token;
    const user = await prisma.user.findFirst({ where: { email: "clinician@coreprescribing.co.uk" } });
    const c = idOf(await (Clinician as any).create({ fullName: "Leaver Clin", clinicianType: "pharmacist", gphcNumber: "2011111", user: user!.id }));
    await (ClinicianClientHistory as any).create({ clinician: c, practice: "prac-leaver", contract: "ARRS", status: "active" });

    // deactivate the leaver's login
    await prisma.user.update({ where: { id: user!.id }, data: { isActive: false } });
    try {
      // access is refused (verifyToken rejects a deactivated account)
      const res = await request(app).get(`/api/clinicians/${c}`).set("Authorization", bearer(clinToken));
      expect(res.status).toBe(403);

      // profile + history are kept
      expect(await (Clinician as any).findById(c).lean()).toBeTruthy();
      expect((await (ClinicianClientHistory as any).find({ clinician: c }).lean()).length).toBeGreaterThanOrEqual(1);

      // a fresh login as the deactivated leaver does not yield a usable session
      const relog = await login("clinician@coreprescribing.co.uk");
      if (relog.body.token) {
        const after = await request(app).get(`/api/clinicians/${c}`).set("Authorization", bearer(relog.body.token));
        expect(after.status).toBe(403);
      }
    } finally {
      await prisma.user.update({ where: { id: user!.id }, data: { isActive: true } }); // restore for other files
    }
  });

  it("CLN 12: removing the last restriction flips is_restricted back to false", async () => {
    const c = idOf(await (Clinician as any).create({ fullName: "Restrict Flip", clinicianType: "ip" }));
    const row = await (RestrictedClinician as any).create({ clinician: c, entityType: "practice", entityId: "flip-A", isActive: true });
    expect(await deriveIsRestricted(c)).toBe(true);
    await (RestrictedClinician as any).findByIdAndUpdate(idOf(row), { isActive: false }); // remove the last one
    expect(await deriveIsRestricted(c)).toBe(false);
  });
});
