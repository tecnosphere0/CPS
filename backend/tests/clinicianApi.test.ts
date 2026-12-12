import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";
import Clinician from "../models/Clinician.js";
import RestrictedClinician from "../models/RestrictedClinician.js";

/**
 * Module 03 / Step 2 — Clinician API security.
 *  CLN 01 create+linked login; AUTH 06 clinician own-record-only (403 on others);
 *  CLN 06/AUTH 08 no leave balance to a clinician; AUTH 09 audit before/after;
 *  CLN 12 derived is_restricted (flagged client only). cps_test only.
 */

const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD environment variable is required for tests");

const bearer = (t: string) => `Bearer ${t}`;
const idOf = (e: any) => String(e?._id ?? e?.id ?? "");
const login = (email: string) => request(app).post("/api/auth/login").send({ email, password: testPassword });

describe("Module 03 / Step 2 — clinician API", () => {
  let sa = "", ops = "", fin = "", clin = "";
  let ownId = "";    // clinician A, linked to the clinician user
  let otherId = "";  // clinician B, not the logged-in clinician

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.TEST_DATABASE_URL =
      process.env.TEST_DATABASE_URL || process.env.DATABASE_URL ||
      "postgresql://postgres@localhost:5432/cps_test?schema=public";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    await setupTestDb();

    sa  = (await login("superadmin@coreprescribing.co.uk")).body.token;
    ops = (await login("ops@coreprescribing.co.uk")).body.token;
    fin = (await login("finance@coreprescribing.co.uk")).body.token;
    clin = (await login("clinician@coreprescribing.co.uk")).body.token;
    expect(sa && ops && fin && clin).toBeTruthy();

    const clinUser = await prisma.user.findFirst({ where: { email: "clinician@coreprescribing.co.uk" } });
    ownId   = idOf(await (Clinician as any).create({ fullName: "Own Clinician", clinicianType: "pharmacist", user: clinUser!.id }));
    otherId = idOf(await (Clinician as any).create({ fullName: "Other Clinician", clinicianType: "technician" }));
  });

  afterAll(async () => { await prisma.$disconnect(); });

  it("CLN 01: creates a clinician with a linked login account (role clinician)", async () => {
    const email = `new.clin.${Date.now()}@coreprescribing.co.uk`;
    const res = await request(app).post("/api/clinicians").set("Authorization", bearer(sa))
      .send({ fullName: "Created Clinician", email, clinicianType: "ip", createLogin: true, loginPassword: "StrongPass123!" });
    expect(res.status).toBe(201);
    expect(res.body.clinician).toBeDefined();
    expect(res.body.userCreated?.role).toBe("clinician");
  });

  it("AUTH 06: a clinician requesting another clinician's profile → 403", async () => {
    const res = await request(app).get(`/api/clinicians/${otherId}`).set("Authorization", bearer(clin));
    expect(res.status).toBe(403);
  });

  it("AUTH 06: a clinician can open their OWN profile (200)", async () => {
    const res = await request(app).get(`/api/clinicians/${ownId}`).set("Authorization", bearer(clin));
    expect(res.status).toBe(200);
    expect(idOf(res.body.clinician)).toBe(ownId);
  });

  it("CLN 06 / AUTH 08: a clinician's own profile carries NO leave balance", async () => {
    const res = await request(app).get(`/api/clinicians/${ownId}`).set("Authorization", bearer(clin));
    expect(res.status).toBe(200);
    expect(res.body.clinician.leaveBalances).toBeUndefined();
    expect(res.body.clinician.alBalance).toBeUndefined();
    expect(res.body.clinician.leave_balances).toBeUndefined();
  });

  it("AUTH 09: editing a profile field writes an audit entry with before + after", async () => {
    const res = await request(app).put(`/api/clinicians/${ownId}`).set("Authorization", bearer(sa))
      .send({ futurePotential: "Promoted to PCN lead" });
    expect(res.status).toBe(200);
    const audit = await prisma.auditLog.findFirst({
      where: { action: "UPDATE_CLINICIAN" },
      orderBy: { createdAt: "desc" },
    });
    expect(audit).toBeTruthy();
    expect(audit?.before).toBeTruthy();
    expect(audit?.after).toBeTruthy();
  });

  it("review #10 / §10 pt6: ops_manager reads a clinician profile (200); finance is now excluded (403)", async () => {
    expect((await request(app).get(`/api/clinicians/${otherId}`).set("Authorization", bearer(ops))).status).toBe(200);
    // §10 pt6 (provisional, now enforced): finance is NOT a clinician-profile reader → 403.
    expect((await request(app).get(`/api/clinicians/${otherId}`).set("Authorization", bearer(fin))).status).toBe(403);
    // finance is also excluded from the clinician LIST.
    expect((await request(app).get(`/api/clinicians`).set("Authorization", bearer(fin))).status).toBe(403);
  });

  it("review #11 / §10 pt7: a clinician's OWN record omits isRestricted + restrictedClients", async () => {
    const res = await request(app).get(`/api/clinicians/${ownId}`).set("Authorization", bearer(clin));
    expect(res.status).toBe(200);
    expect(res.body.clinician.isRestricted).toBeUndefined();
    expect(res.body.clinician.restrictedClients).toBeUndefined();
  });

  it("review #10 / §10 pt5: the ops_manager clinician LIST is scoped to their own staff (createdBy)", async () => {
    const ts = Date.now();
    const opsMade = await request(app).post("/api/clinicians").set("Authorization", bearer(ops))
      .send({ fullName: "Ops Made", email: `ops.made.${ts}@coreprescribing.co.uk`, clinicianType: "ip" });
    expect(opsMade.status).toBe(201);
    const opsMadeId = idOf(opsMade.body.clinician);

    const saMade = await request(app).post("/api/clinicians").set("Authorization", bearer(sa))
      .send({ fullName: "SA Made", email: `sa.made.${ts}@coreprescribing.co.uk`, clinicianType: "ip" });
    expect(saMade.status).toBe(201);
    const saMadeId = idOf(saMade.body.clinician);

    const list = await request(app).get("/api/clinicians").set("Authorization", bearer(ops));
    expect(list.status).toBe(200);
    const ids = (list.body.clinicians || list.body.data || []).map((c: any) => idOf(c));
    expect(ids).toContain(opsMadeId);        // ops sees the clinician it created
    expect(ids).not.toContain(saMadeId);     // ops does NOT see another owner's clinician
  });

  it("CLN 12: is_restricted derived — flagged client shown; other client not listed (no block)", async () => {
    await (RestrictedClinician as any).create({ clinician: otherId, entityType: "practice", entityId: "flagged-A", isActive: true });
    const res = await request(app).get(`/api/clinicians/${otherId}`).set("Authorization", bearer(sa));
    expect(res.status).toBe(200);
    expect(res.body.clinician.isRestricted).toBe(true);
    const flagged = (res.body.clinician.restrictedClients || []).map((r: any) => r.entityId);
    expect(flagged).toContain("flagged-A");
    expect(flagged).not.toContain("other-B"); // a non-flagged client is never listed/blocked
  });
});
