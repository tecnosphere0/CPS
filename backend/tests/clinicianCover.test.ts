import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";
import Clinician from "../models/Clinician.js";
import ClinicianClientHistory from "../models/ClinicianClientHistory.js";
import ClinicianLeaveEntry from "../models/ClinicianLeaveEntry.js";

/**
 * Module 03 / Step 5 — availability, cover search (CLN 11), surgery/entity access (CLN 05),
 * combined leave balance (CLN 06, management only; clinician never sees balances). cps_test only.
 */

const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD required");
const bearer = (t: string) => `Bearer ${t}`;
const idOf = (e: any) => String(e?._id ?? e?.id ?? "");
const login = (email: string) => request(app).post("/api/auth/login").send({ email, password: testPassword });

describe("Module 03 / Step 5 — availability, cover search, access, combined leave", () => {
  let sa = "", ops = "", clin = "", comp = "";
  let ownId = "", otherId = "";
  const PRAC = "prac-step5";

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.TEST_DATABASE_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || "postgresql://postgres@localhost:5432/cps_test?schema=public";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    await setupTestDb();

    sa   = (await login("superadmin@coreprescribing.co.uk")).body.token;
    ops  = (await login("ops@coreprescribing.co.uk")).body.token;
    clin = (await login("clinician@coreprescribing.co.uk")).body.token;
    comp = (await login("training@coreprescribing.co.uk")).body.token;   // compliance_training
    const clinUser = await prisma.user.findFirst({ where: { email: "clinician@coreprescribing.co.uk" } });

    ownId   = idOf(await (Clinician as any).create({ fullName: "Own IP", clinicianType: "ip", status: "active", systemsInUse: ["EMIS"], user: clinUser!.id }));
    otherId = idOf(await (Clinician as any).create({ fullName: "Other Pharma", clinicianType: "pharmacist", status: "active", systemsInUse: ["SystmOne"] }));

    // access + leave data at one practice
    await (ClinicianClientHistory as any).create({ clinician: ownId, practice: PRAC, contract: "ARRS", status: "active", systemAccess: [{ system: "EMIS", status: "granted" }] });
    await (ClinicianClientHistory as any).create({ clinician: otherId, practice: PRAC, contract: "ARRS", status: "active", systemAccess: [{ system: "SystmOne", status: "granted" }] });
    await (ClinicianLeaveEntry as any).create({ clinician: ownId, contract: "ARRS", leaveType: "annual", approved: true, days: 5 });
    await (ClinicianLeaveEntry as any).create({ clinician: otherId, contract: "ARRS", leaveType: "annual", approved: true, days: 3 });
  });

  afterAll(async () => { await prisma.$disconnect(); });

  it("CLN 11: clinician marks Tuesday free; cover search EMIS+Tue+IP returns the clinician ONLY if all match", async () => {
    // clinician sets own availability (self)
    const set = await request(app).put(`/api/clinicians/${ownId}/availability`).set("Authorization", bearer(clin)).send({ availability: { days: ["Tue"], hours: 8 } });
    expect(set.status).toBe(200);

    // all filters match -> appears (super_admin = unscoped reader)
    const hit = await request(app).get("/api/clinicians/cover-search").query({ system: "EMIS", day: "Tue", type: "ip" }).set("Authorization", bearer(sa));
    expect(hit.status).toBe(200);
    expect(hit.body.clinicians.map((c: any) => c.id)).toContain(ownId);

    // one filter differs (Wed) -> excluded
    const miss = await request(app).get("/api/clinicians/cover-search").query({ system: "EMIS", day: "Wed", type: "ip" }).set("Authorization", bearer(sa));
    expect(miss.body.clinicians.map((c: any) => c.id)).not.toContain(ownId);

    // wrong system -> excluded
    const missSys = await request(app).get("/api/clinicians/cover-search").query({ system: "SystmOne", day: "Tue", type: "ip" }).set("Authorization", bearer(sa));
    expect(missSys.body.clinicians.map((c: any) => c.id)).not.toContain(ownId);
  });

  it("CLN 11 (review #5): an inactive/onboarding clinician is NOT returned by cover search", async () => {
    const inactive = idOf(await (Clinician as any).create({ fullName: "Inactive Tech", clinicianType: "technician", status: "inactive", availability: { days: ["Tue"] } }));
    const res = await request(app).get("/api/clinicians/cover-search").query({ day: "Tue", type: "technician" }).set("Authorization", bearer(sa));
    expect(res.status).toBe(200);
    expect(res.body.clinicians.map((c: any) => c.id)).not.toContain(inactive);
  });

  it("CLN 11 (review #8 / §10 pt9): day + time-range window returns only a clinician whose range COVERS it", async () => {
    const a = idOf(await (Clinician as any).create({ fullName: "Range A", clinicianType: "ip", status: "active", availability: { ranges: [{ day: "Tue", from: "09:00", to: "12:00" }] } }));
    const b = idOf(await (Clinician as any).create({ fullName: "Range B", clinicianType: "ip", status: "active", availability: { ranges: [{ day: "Tue", from: "17:00", to: "20:00" }] } }));
    const res = await request(app).get("/api/clinicians/cover-search").query({ day: "Tue", from: "09:00", to: "12:00", type: "ip" }).set("Authorization", bearer(sa));
    expect(res.status).toBe(200);
    const ids = res.body.clinicians.map((c: any) => c.id);
    expect(ids).toContain(a);       // 09:00–12:00 covers the window
    expect(ids).not.toContain(b);   // 17:00–20:00 does not
  });

  it("CLN 05: entity access view lists every clinician with access + a demobilisation take-off list", async () => {
    const res = await request(app).get(`/api/clinicians/access/practice/${PRAC}`).set("Authorization", bearer(ops));
    expect(res.status).toBe(200);
    const accessIds = res.body.access.map((a: any) => a.clinicianId);
    expect(accessIds).toEqual(expect.arrayContaining([ownId, otherId]));
    const takeOffIds = res.body.takeOff.map((t: any) => t.clinicianId);
    expect(takeOffIds).toEqual(expect.arrayContaining([ownId, otherId]));
  });

  it("CLN 06: ops combined leave balance at the practice equals the sum across its clinicians", async () => {
    const res = await request(app).get(`/api/clinicians/leave-balance/combined/practice/${PRAC}`).set("Authorization", bearer(ops));
    expect(res.status).toBe(200);
    expect(res.body.clinicians).toBe(2);
    const arrs = res.body.combined.find((c: any) => c.contract === "ARRS");
    expect(arrs.used).toBe(8);          // 5 + 3
    expect(arrs.total).toBe(56);        // 28 + 28
    expect(arrs.remaining).toBe(48);    // 56 - 8
  });

  it("CLN 06/AUTH 08: a clinician is refused cover search and combined leave balance (403)", async () => {
    expect((await request(app).get("/api/clinicians/cover-search").set("Authorization", bearer(clin))).status).toBe(403);
    expect((await request(app).get(`/api/clinicians/leave-balance/combined/practice/${PRAC}`).set("Authorization", bearer(clin))).status).toBe(403);
  });

  it("review #4 / AUTH 08 §7.1: compliance_training is refused the combined leave balance (403)", async () => {
    const res = await request(app).get(`/api/clinicians/leave-balance/combined/practice/${PRAC}`).set("Authorization", bearer(comp));
    expect(res.status).toBe(403);
  });

  it("AUTH 06: a clinician cannot set another clinician's availability (403)", async () => {
    const res = await request(app).put(`/api/clinicians/${otherId}/availability`).set("Authorization", bearer(clin)).send({ availability: { days: ["Mon"] } });
    expect(res.status).toBe(403);
  });
});
