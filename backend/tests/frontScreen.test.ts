import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";

/**
 * Module 02 — §10.6 internal, read-only client front screen (PCN-scoped).
 *  - GET /api/clients/pcn/:id/front-screen assembles identity + monthly meetings
 *    + clinician meetings (noted gap) + documents.
 *  - §10.3 READ matrix: finance 200, compliance_training 403.
 *  - read-only: calling it produces no write side-effects.
 * cps_test only.
 */

const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD environment variable is required for tests");

const bearer = (t: string) => `Bearer ${t}`;
const idOf = (e: any) => String(e?._id ?? e?.id ?? "");
const MB = 1024 * 1024;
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

describe("Module 02 — §10.6 client front screen", () => {
  const tok: Record<string, string> = {};
  let pcnId = "";

  const login = (email: string) =>
    request(app).post("/api/auth/login").send({ email, password: testPassword });
  const frontScreen = (token: string, id: string) =>
    request(app).get(`/api/clients/pcn/${id}/front-screen`).set("Authorization", bearer(token));
  const getMeetings = (id: string) =>
    request(app).get(`/api/clients/pcn/${id}/meetings`).set("Authorization", bearer(tok.super_admin));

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

    pcnId = idOf((await request(app).post("/api/clients/pcn").set("Authorization", bearer(tok.super_admin)).send({ name: "Front Screen PCN" })).body.pcn);
    // seed an upcoming + a past meeting
    await request(app).post(`/api/clients/pcn/${pcnId}/meetings`).set("Authorization", bearer(tok.super_admin)).send({ month: "Future", type: "monthly_review", date: daysFromNow(21) });
    await request(app).post(`/api/clients/pcn/${pcnId}/meetings`).set("Authorization", bearer(tok.super_admin)).send({ month: "Past", type: "monthly_review", date: daysFromNow(-21) });
    // seed a report in the archive
    await request(app).post(`/api/clients/pcn/${pcnId}/reporting-archive`).set("Authorization", bearer(tok.super_admin))
      .send({ fileUrl: "https://storage.example/r.pdf", fileName: "r.pdf", mimeType: "application/pdf", fileSize: 1 * MB, month: 3, year: 2026 });
  });

  afterAll(async () => { await prisma.$disconnect(); });

  // ── Payload assembly ─────────────────────────────────────────────────────────
  it("assembles identity, meetings, clinician meetings and documents", async () => {
    const res = await frontScreen(tok.super_admin, pcnId);
    expect(res.status).toBe(200);

    expect(res.body.entity?.name).toBe("Front Screen PCN");
    expect(res.body.entity?.status).toBe("Active");

    expect(Array.isArray(res.body.monthlyMeetings?.upcoming)).toBe(true);
    expect(res.body.monthlyMeetings.upcoming.length).toBeGreaterThanOrEqual(1);
    expect(res.body.monthlyMeetings.recent.length).toBeGreaterThanOrEqual(1);

    // clinician meetings: present with the noted gap (roster may be empty)
    expect(res.body.clinicianMeetings).toBeDefined();
    expect(Array.isArray(res.body.clinicianMeetings.clinicians)).toBe(true);
    expect(typeof res.body.clinicianMeetings.note).toBe("string");

    expect(Array.isArray(res.body.documents)).toBe(true);
    expect(res.body.documents.length).toBeGreaterThanOrEqual(1);

    expect(res.body.counts).toBeDefined();
  });

  it("returns 404 for a non-existent PCN", async () => {
    const res = await frontScreen(tok.super_admin, "00000000-0000-0000-0000-000000000000");
    expect(res.status).toBe(404);
  });

  // ── RBAC (§10.3 read matrix) ─────────────────────────────────────────────────
  it("allows finance to read the front screen (200)", async () => {
    const res = await frontScreen(tok.finance, pcnId);
    expect(res.status).toBe(200);
  });

  it("denies compliance_training (403)", async () => {
    const res = await frontScreen(tok.compliance_training, pcnId);
    expect(res.status).toBe(403);
  });

  // ── Read-only: no write side-effects ─────────────────────────────────────────
  it("does not mutate data when read", async () => {
    const before = (await getMeetings(pcnId)).body.meetings.length;
    const docsBefore = (await frontScreen(tok.super_admin, pcnId)).body.documents.length;

    await frontScreen(tok.super_admin, pcnId);
    await frontScreen(tok.super_admin, pcnId);

    const after = (await getMeetings(pcnId)).body.meetings.length;
    const docsAfter = (await frontScreen(tok.super_admin, pcnId)).body.documents.length;
    expect(after).toBe(before);
    expect(docsAfter).toBe(docsBefore);
  });
});
