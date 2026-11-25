import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";

/**
 * Module 02 — §10.10 meetings (type enum) + tracker.
 *  - meeting type is the approved enum {monthly_review, ad_hoc, onboarding, other};
 *    invalid enum → 400; missing month → VALIDATION_ERROR.
 *  - tracker: upcoming meeting → booked; past-only or none → not-booked + noMeeting.
 *  - tracker read follows the §10.3 matrix (finance read; compliance_training none).
 * Meetings live only at the PCN level, so the tracker is PCN-scoped. cps_test only.
 */

const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD environment variable is required for tests");

const bearer = (t: string) => `Bearer ${t}`;
const idOf = (e: any) => String(e?._id ?? e?.id ?? "");
const daysFromNow = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return d.toISOString().split("T")[0];
};

const EMAILS: Record<string, string> = {
  super_admin: "superadmin@coreprescribing.co.uk",
  finance: "finance@coreprescribing.co.uk",
  compliance_training: "training@coreprescribing.co.uk",
};

describe("Module 02 — §10.10 meetings type + tracker", () => {
  const tok: Record<string, string> = {};
  let icbId = "";

  const login = (email: string) =>
    request(app).post("/api/auth/login").send({ email, password: testPassword });
  const createPCN = (name: string) =>
    request(app).post("/api/clients/pcn").set("Authorization", bearer(tok.super_admin)).send({ name, icb: icbId });
  const addMeeting = (pcnId: string, body: any) =>
    request(app).post(`/api/clients/pcn/${pcnId}/meetings`).set("Authorization", bearer(tok.super_admin)).send(body);
  const tracker = (token: string, status?: string) =>
    request(app).get(`/api/clients/pcn/meetings-tracker${status ? `?status=${status}` : ""}`).set("Authorization", bearer(token));

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.TEST_DATABASE_URL =
      process.env.TEST_DATABASE_URL || process.env.DATABASE_URL ||
      "postgresql://postgres@localhost:5432/cps_test?schema=public";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    await setupTestDb();

    for (const [role, email] of Object.entries(EMAILS)) {
      tok[role] = (await login(email)).body.token;
      expect(tok[role]).toBeDefined();
    }
    icbId = idOf((await request(app).post("/api/clients/icb").set("Authorization", bearer(tok.super_admin)).send({ name: "Tracker ICB" })).body.icb);
  });

  afterAll(async () => { await prisma.$disconnect(); });

  const rowFor = async (pcnId: string, status?: string) => {
    const res = await tracker(tok.super_admin, status);
    expect(res.status).toBe(200);
    return (res.body.clients || []).find((c: any) => String(c._id) === String(pcnId));
  };

  // ── Meeting type enum ────────────────────────────────────────────────────────
  it("accepts an approved meeting type and returns it", async () => {
    const pcnId = idOf((await createPCN("Type PCN")).body.pcn);
    const res = await addMeeting(pcnId, { month: "Apr-2026", type: "ad_hoc", date: daysFromNow(10) });
    expect(res.status).toBe(200);
    const saved = (res.body.meetings || []).find((m: any) => m.month === "Apr-2026");
    expect(saved?.type).toBe("ad_hoc");
  });

  it("defaults the type to 'other' when none is supplied", async () => {
    const pcnId = idOf((await createPCN("Default Type PCN")).body.pcn);
    const res = await addMeeting(pcnId, { month: "May-2026", date: daysFromNow(5) });
    expect(res.status).toBe(200);
    const saved = (res.body.meetings || []).find((m: any) => m.month === "May-2026");
    expect(saved?.type).toBe("other");
  });

  it("rejects an invalid meeting type (400 VALIDATION_ERROR)", async () => {
    const pcnId = idOf((await createPCN("Bad Type PCN")).body.pcn);
    const res = await addMeeting(pcnId, { month: "Jun-2026", type: "banquet" });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("VALIDATION_ERROR");
  });

  it("rejects a meeting with no month (400 VALIDATION_ERROR)", async () => {
    const pcnId = idOf((await createPCN("No Month PCN")).body.pcn);
    const res = await addMeeting(pcnId, { type: "monthly_review", date: daysFromNow(3) });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("VALIDATION_ERROR");
  });

  // ── Tracker status ───────────────────────────────────────────────────────────
  it("marks a PCN with an upcoming meeting as booked", async () => {
    const pcnId = idOf((await createPCN("Booked PCN")).body.pcn);
    await addMeeting(pcnId, { month: "Jul-2026", type: "monthly_review", date: daysFromNow(14) });
    const row = await rowFor(pcnId);
    expect(row).toBeDefined();
    expect(row.booked).toBe(true);
    expect(row.noMeeting).toBe(false);
    expect(row.nextMeeting?.type).toBe("monthly_review");
  });

  it("marks a PCN with only a past meeting as not-booked + noMeeting", async () => {
    const pcnId = idOf((await createPCN("Past-only PCN")).body.pcn);
    await addMeeting(pcnId, { month: "Jan-2020", type: "monthly_review", date: daysFromNow(-30) });
    const row = await rowFor(pcnId);
    expect(row.booked).toBe(false);
    expect(row.noMeeting).toBe(true);
    expect(row.nextMeeting).toBeNull();
  });

  it("marks a PCN with no meetings as not-booked + noMeeting", async () => {
    const pcnId = idOf((await createPCN("No-meeting PCN")).body.pcn);
    const row = await rowFor(pcnId);
    expect(row.booked).toBe(false);
    expect(row.noMeeting).toBe(true);
    expect(row.totalMeetings).toBe(0);
  });

  it("does not count a cancelled future meeting as booked", async () => {
    const pcnId = idOf((await createPCN("Cancelled PCN")).body.pcn);
    await addMeeting(pcnId, { month: "Aug-2026", type: "other", date: daysFromNow(20), status: "cancelled" });
    const row = await rowFor(pcnId);
    expect(row.booked).toBe(false);
  });

  it("filters the tracker by booked / not-booked", async () => {
    const bookedId = idOf((await createPCN("Filter Booked PCN")).body.pcn);
    const notId = idOf((await createPCN("Filter Not PCN")).body.pcn);
    await addMeeting(bookedId, { month: "Sep-2026", type: "onboarding", date: daysFromNow(12) });

    const booked = await tracker(tok.super_admin, "booked");
    const bookedIds = (booked.body.clients || []).map((c: any) => String(c._id));
    expect(bookedIds).toContain(bookedId);
    expect(bookedIds).not.toContain(notId);

    const notBooked = await tracker(tok.super_admin, "not-booked");
    const notIds = (notBooked.body.clients || []).map((c: any) => String(c._id));
    expect(notIds).toContain(notId);
    expect(notIds).not.toContain(bookedId);
  });

  it("returns summary counts", async () => {
    const res = await tracker(tok.super_admin);
    expect(res.status).toBe(200);
    expect(res.body.summary).toBeDefined();
    expect(typeof res.body.summary.total).toBe("number");
    expect(res.body.summary.booked + res.body.summary.notBooked).toBe(res.body.summary.total);
  });

  // ── RBAC on the tracker endpoint (§10.3) ─────────────────────────────────────
  it("allows finance to read the tracker (200)", async () => {
    const res = await tracker(tok.finance);
    expect(res.status).toBe(200);
  });

  it("denies compliance_training on the tracker (403)", async () => {
    const res = await tracker(tok.compliance_training);
    expect(res.status).toBe(403);
  });
});
