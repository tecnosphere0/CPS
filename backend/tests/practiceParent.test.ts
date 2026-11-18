import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";

/**
 * Module 02 / CLI 01 — Practice parent rule.
 *
 * A Practice must link to an EXISTING PCN (an INT is a renamed PCN, same record type).
 * Creating or re-parenting a Practice under an ICB, a Federation, or a non-existent parent
 * must be refused with HTTP 400. Implements the Section 8 test rows:
 *   - "Create a practice under a PCN"                     -> parent saved.
 *   - "Link a Practice directly to an ICB or Federation"  -> Refused.
 *
 * Auth: pure Bearer requests bypass CSRF (middleware/csrf.ts), so the suite uses the
 * bearer token returned by login in test mode (AUTH_RETURN_TOKEN_IN_BODY=true).
 */

const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) {
  throw new Error("TEST_PASSWORD environment variable is required for tests");
}

const bearer = (token: string) => `Bearer ${token}`;
const idOf = (entity: any): string => String(entity?._id ?? entity?.id ?? "");

describe("Module 02 / CLI 01: Practice must link to an existing PCN", () => {
  let adminToken: string;
  let icbId: string;
  let federationId: string;
  let pcnId: string;

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.TEST_DATABASE_URL =
      process.env.TEST_DATABASE_URL ||
      process.env.DATABASE_URL ||
      "postgresql://postgres@localhost:5432/cps_test?schema=public";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;

    // Reset and seed the isolated cps_test database (never touches cps-dev).
    await setupTestDb();

    const loginRes = await request(app)
      .post("/api/auth/login")
      .send({ email: "superadmin@coreprescribing.co.uk", password: testPassword });
    expect(loginRes.status).toBe(200);
    adminToken = loginRes.body.token;
    expect(adminToken).toBeDefined();

    // Seed hierarchy via the real admin API path.
    const icbRes = await request(app)
      .post("/api/clients/icb")
      .set("Authorization", bearer(adminToken))
      .send({ name: "Test ICB CLI01" });
    expect(icbRes.status).toBe(201);
    icbId = idOf(icbRes.body.icb);

    const fedRes = await request(app)
      .post("/api/clients/federation")
      .set("Authorization", bearer(adminToken))
      .send({ name: "Test Federation CLI01", icb: icbId });
    expect(fedRes.status).toBe(201);
    federationId = idOf(fedRes.body.federation);

    const pcnRes = await request(app)
      .post("/api/clients/pcn")
      .set("Authorization", bearer(adminToken))
      .send({ name: "Test PCN CLI01", icb: icbId });
    expect(pcnRes.status).toBe(201);
    pcnId = idOf(pcnRes.body.pcn);

    expect(icbId).not.toBe("");
    expect(federationId).not.toBe("");
    expect(pcnId).not.toBe("");
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("a. creates a Practice under a valid PCN (201) and saves the parent", async () => {
    const res = await request(app)
      .post("/api/clients/practice")
      .set("Authorization", bearer(adminToken))
      .send({ name: "Valid Practice under PCN", pcn: pcnId });

    expect(res.status).toBe(201);
    expect(res.body.practice).toBeDefined();
    expect(idOf(res.body.practice.pcn)).toBe(pcnId);
  });

  it("b. refuses a Practice parented to an ICB (400)", async () => {
    const res = await request(app)
      .post("/api/clients/practice")
      .set("Authorization", bearer(adminToken))
      .send({ name: "Bad Practice under ICB", pcn: icbId });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/existing PCN/i);
  });

  it("c. refuses a Practice parented to a Federation (400)", async () => {
    const res = await request(app)
      .post("/api/clients/practice")
      .set("Authorization", bearer(adminToken))
      .send({ name: "Bad Practice under Federation", pcn: federationId });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/existing PCN/i);
  });

  it("d. refuses a Practice with a non-existent parent (400)", async () => {
    const res = await request(app)
      .post("/api/clients/practice")
      .set("Authorization", bearer(adminToken))
      .send({ name: "Bad Practice missing parent", pcn: "00000000-0000-0000-0000-000000000000" });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/existing PCN/i);
  });

  it("e. refuses re-parenting an existing Practice to an ICB or Federation (400)", async () => {
    const created = await request(app)
      .post("/api/clients/practice")
      .set("Authorization", bearer(adminToken))
      .send({ name: "Reparent Practice", pcn: pcnId });
    expect(created.status).toBe(201);
    const practiceId = idOf(created.body.practice);
    expect(practiceId).not.toBe("");

    const toIcb = await request(app)
      .put(`/api/clients/practice/${practiceId}`)
      .set("Authorization", bearer(adminToken))
      .send({ pcn: icbId });
    expect(toIcb.status).toBe(400);
    expect(toIcb.body.message).toMatch(/existing PCN/i);

    const toFed = await request(app)
      .put(`/api/clients/practice/${practiceId}`)
      .set("Authorization", bearer(adminToken))
      .send({ pcn: federationId });
    expect(toFed.status).toBe(400);
    expect(toFed.body.message).toMatch(/existing PCN/i);
  });
});
