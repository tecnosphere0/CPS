import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";

/**
 * Module 02 / CLI 05 — communication (contact-history) access log.
 * Opening a communication entry appends { user, userName, readAt } to its readBy[],
 * getContactHistory returns the full readBy. readBy is an append-only, complete access
 * history (every access, who + when) — a GDPR audit trail; nothing is deduped or
 * overwritten. Same approach as the document access log. cps_test only.
 */

const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) {
  throw new Error("TEST_PASSWORD environment variable is required for tests");
}

const bearer = (token: string) => `Bearer ${token}`;
const idOf = (entity: any): string => String(entity?._id ?? entity?.id ?? "");

describe("Module 02 / CLI 05: communication (contact-history) access log", () => {
  let adminToken: string;
  let directorToken: string;
  let icbId: string;
  let logId: string;

  const getHistory = () =>
    request(app)
      .get(`/api/clients/icb/${icbId}/history`)
      .set("Authorization", bearer(adminToken));

  const findEntry = (body: any) => (body.logs || []).find((l: any) => idOf(l) === logId);

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.TEST_DATABASE_URL =
      process.env.TEST_DATABASE_URL ||
      process.env.DATABASE_URL ||
      "postgresql://postgres@localhost:5432/cps_test?schema=public";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;

    await setupTestDb();

    adminToken = (await request(app).post("/api/auth/login")
      .send({ email: "superadmin@coreprescribing.co.uk", password: testPassword })).body.token;
    directorToken = (await request(app).post("/api/auth/login")
      .send({ email: "director@coreprescribing.co.uk", password: testPassword })).body.token;
    expect(adminToken).toBeDefined();
    expect(directorToken).toBeDefined();

    const icb = await request(app).post("/api/clients/icb")
      .set("Authorization", bearer(adminToken)).send({ name: "Comms Access ICB" });
    expect(icb.status).toBe(201);
    icbId = idOf(icb.body.icb);

    const log = await request(app).post(`/api/clients/icb/${icbId}/history`)
      .set("Authorization", bearer(adminToken))
      .send({ subject: "Board call", type: "call", notes: "n", date: "2026-05-05" });
    expect(log.status).toBe(201);
    logId = idOf(log.body.log);
    expect(logId).not.toBe("");
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("logs { user, userName, readAt } into the entry's readBy and getContactHistory returns it", async () => {
    const before = Date.now();
    const res = await request(app)
      .post(`/api/clients/icb/${icbId}/history/${logId}/access`)
      .set("Authorization", bearer(adminToken));
    expect(res.status).toBe(201);
    expect(res.body.entry.user).toBeTruthy();
    expect(res.body.entry.readAt).toBeTruthy();

    const hist = await getHistory();
    expect(hist.status).toBe(200);
    const entry = findEntry(hist.body);
    expect(entry).toBeDefined();
    expect(Array.isArray(entry.readBy)).toBe(true);
    expect(entry.readBy.length).toBe(1);
    expect(entry.readBy[0].user).toBeTruthy();
    expect(entry.readBy[0].userName).toBeTruthy();
    expect(new Date(entry.readBy[0].readAt).getTime()).toBeGreaterThanOrEqual(before - 5000);
  });

  it("records EVERY access as a full audit trail (same user not collapsed)", async () => {
    await request(app).post(`/api/clients/icb/${icbId}/history/${logId}/access`).set("Authorization", bearer(adminToken));
    await request(app).post(`/api/clients/icb/${icbId}/history/${logId}/access`).set("Authorization", bearer(adminToken));

    const entry = findEntry((await getHistory()).body);
    // Same user accessed 3x total (1 in the previous test + 2 here) -> 3 readBy rows.
    expect(entry.readBy.length).toBe(3);
    const users = new Set(entry.readBy.map((r: any) => String(r.user)));
    expect(users.size).toBe(1);
    // Stored in append order (oldest -> newest): last row is the most recent.
    const times = entry.readBy.map((r: any) => new Date(r.readAt).getTime());
    expect(times[times.length - 1]).toBeGreaterThanOrEqual(times[0]);
  });

  it("accumulates a second distinct user's accesses too (all retained)", async () => {
    const res = await request(app)
      .post(`/api/clients/icb/${icbId}/history/${logId}/access`)
      .set("Authorization", bearer(directorToken));
    expect(res.status).toBe(201);

    const entry = findEntry((await getHistory()).body);
    // 3 admin accesses + 1 director access = 4 retained rows (nothing dropped).
    expect(entry.readBy.length).toBe(4);
    const users = new Set(entry.readBy.map((r: any) => String(r.user)));
    expect(users.size).toBe(2);
  });

  it("rejects an unauthenticated access-log write (401)", async () => {
    const res = await request(app).post(`/api/clients/icb/${icbId}/history/${logId}/access`);
    expect(res.status).toBe(401);
  });

  it("returns 404 for a non-existent communication entry", async () => {
    const res = await request(app)
      .post(`/api/clients/icb/${icbId}/history/00000000-0000-0000-0000-000000000000/access`)
      .set("Authorization", bearer(adminToken));
    expect(res.status).toBe(404);
  });
});
