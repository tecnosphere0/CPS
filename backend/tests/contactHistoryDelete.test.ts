import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";

/**
 * Module 02 / CLI 05 — Contact History delete (route is superOnly).
 * super_admin can delete an entry and it disappears from getContactHistory;
 * a non-super role (director) is rejected with 403. cps_test DB only;
 * bearer auth bypasses CSRF.
 */

const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) {
  throw new Error("TEST_PASSWORD environment variable is required for tests");
}

const bearer = (token: string) => `Bearer ${token}`;
const idOf = (entity: any): string => String(entity?._id ?? entity?.id ?? "");

describe("Module 02 / CLI 05: Contact History delete (superOnly)", () => {
  let adminToken: string;
  let directorToken: string;
  let icbId: string;

  const addEntry = (subject: string) =>
    request(app)
      .post(`/api/clients/icb/${icbId}/history`)
      .set("Authorization", bearer(adminToken))
      .send({ subject, type: "call", notes: "n", date: "2026-05-05" });

  const getHistory = () =>
    request(app)
      .get(`/api/clients/icb/${icbId}/history`)
      .set("Authorization", bearer(adminToken));

  const findEntry = (body: any, logId: string) =>
    (body.logs || []).find((l: any) => idOf(l) === logId);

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
      .set("Authorization", bearer(adminToken)).send({ name: "Delete Test ICB" });
    expect(icb.status).toBe(201);
    icbId = idOf(icb.body.icb);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("rejects a non-super role (director) deleting a contact-history entry (403)", async () => {
    const add = await addEntry("Director cannot delete this");
    expect(add.status).toBe(201);
    const logId = idOf(add.body.log);

    const res = await request(app)
      .delete(`/api/clients/history/${logId}`)
      .set("Authorization", bearer(directorToken));
    expect(res.status).toBe(403);

    // The entry must still be present after the forbidden attempt.
    const hist = await getHistory();
    expect(hist.status).toBe(200);
    expect(findEntry(hist.body, logId)).toBeDefined();
  });

  it("lets super_admin delete an entry and it is absent from getContactHistory (200)", async () => {
    const add = await addEntry("Super admin will delete this");
    expect(add.status).toBe(201);
    const logId = idOf(add.body.log);

    // Present before delete.
    expect(findEntry((await getHistory()).body, logId)).toBeDefined();

    const res = await request(app)
      .delete(`/api/clients/history/${logId}`)
      .set("Authorization", bearer(adminToken));
    expect(res.status).toBe(200);

    // Absent after delete.
    const hist = await getHistory();
    expect(hist.status).toBe(200);
    expect(findEntry(hist.body, logId)).toBeUndefined();
  });

  it("rejects an unauthenticated delete (401)", async () => {
    const add = await addEntry("Needs auth to delete");
    expect(add.status).toBe(201);
    const logId = idOf(add.body.log);

    const res = await request(app).delete(`/api/clients/history/${logId}`);
    expect(res.status).toBe(401);
  });
});
