import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";

/**
 * Module 02 / CLI 05 — document access log on client records.
 * Opening a document records { user, userName, documentId, documentName, openedAt } on the
 * entity, and the read path returns it (most recent first), filterable by document.
 * Bearer auth bypasses CSRF (middleware/csrf.ts); cps_test DB only.
 */

const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) {
  throw new Error("TEST_PASSWORD environment variable is required for tests");
}

const bearer = (token: string) => `Bearer ${token}`;
const idOf = (entity: any): string => String(entity?._id ?? entity?.id ?? "");

describe("Module 02 / CLI 05: document access log on client records", () => {
  let adminToken: string;
  let icbId: string;

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.TEST_DATABASE_URL =
      process.env.TEST_DATABASE_URL ||
      process.env.DATABASE_URL ||
      "postgresql://postgres@localhost:5432/cps_test?schema=public";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;

    await setupTestDb();

    const loginRes = await request(app)
      .post("/api/auth/login")
      .send({ email: "superadmin@coreprescribing.co.uk", password: testPassword });
    expect(loginRes.status).toBe(200);
    adminToken = loginRes.body.token;

    const icbRes = await request(app)
      .post("/api/clients/icb")
      .set("Authorization", bearer(adminToken))
      .send({ name: "Access Log Test ICB" });
    expect(icbRes.status).toBe(201);
    icbId = idOf(icbRes.body.icb);
    expect(icbId).not.toBe("");
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("records an access entry (user + timestamp + document) and returns it on the read path", async () => {
    const before = Date.now();
    const logRes = await request(app)
      .post(`/api/clients/icb/${icbId}/documents/doc-123/access`)
      .set("Authorization", bearer(adminToken))
      .send({ documentName: "CQC Registration.pdf" });

    expect(logRes.status).toBe(201);
    expect(logRes.body.entry).toBeDefined();
    expect(logRes.body.entry.documentId).toBe("doc-123");
    expect(logRes.body.entry.documentName).toBe("CQC Registration.pdf");
    expect(logRes.body.entry.user).toBeTruthy();
    expect(logRes.body.entry.openedAt).toBeTruthy();

    const readRes = await request(app)
      .get(`/api/clients/icb/${icbId}/documents/access-log`)
      .set("Authorization", bearer(adminToken));

    expect(readRes.status).toBe(200);
    expect(Array.isArray(readRes.body.accessLog)).toBe(true);
    expect(readRes.body.accessLog.length).toBeGreaterThanOrEqual(1);

    const entry = readRes.body.accessLog[0];
    expect(entry.documentId).toBe("doc-123");
    expect(entry.documentName).toBe("CQC Registration.pdf");
    expect(entry.user).toBeTruthy();
    expect(new Date(entry.openedAt).getTime()).toBeGreaterThanOrEqual(before - 5000);
  });

  it("returns most-recent-first and supports filtering by documentId", async () => {
    await request(app)
      .post(`/api/clients/icb/${icbId}/documents/doc-999/access`)
      .set("Authorization", bearer(adminToken))
      .send({ documentName: "Indemnity.pdf" });

    const all = await request(app)
      .get(`/api/clients/icb/${icbId}/documents/access-log`)
      .set("Authorization", bearer(adminToken));
    expect(all.status).toBe(200);
    // Most recent first -> the just-opened doc-999 leads.
    expect(all.body.accessLog[0].documentId).toBe("doc-999");

    const filtered = await request(app)
      .get(`/api/clients/icb/${icbId}/documents/access-log?documentId=doc-123`)
      .set("Authorization", bearer(adminToken));
    expect(filtered.status).toBe(200);
    expect(filtered.body.accessLog.every((e: any) => e.documentId === "doc-123")).toBe(true);
    expect(filtered.body.accessLog.length).toBeGreaterThanOrEqual(1);
  });

  it("rejects an unauthenticated access-log write (401)", async () => {
    const res = await request(app)
      .post(`/api/clients/icb/${icbId}/documents/doc-123/access`)
      .send({ documentName: "x" });
    expect(res.status).toBe(401);
  });
});
