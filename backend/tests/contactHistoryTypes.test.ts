import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";

/**
 * Module 02 / D5 / CLI 05 — contact-history entry types.
 *  The six signed types (emails, calls, meetings, contracts, complaints,
 *  system access requests) are accepted; an unknown type is rejected (400
 *  VALIDATION_ERROR). cps_test only.
 */

const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD environment variable is required for tests");

const bearer = (t: string) => `Bearer ${t}`;
const idOf = (e: any) => String(e?._id ?? e?.id ?? "");

const SIX_TYPES = ["email", "call", "meeting", "contract", "complaint", "system_access"] as const;

describe("Module 02 / D5 — contact-history entry types", () => {
  let token = "";
  let pcnId = "";

  const login = (email: string) => request(app).post("/api/auth/login").send({ email, password: testPassword });
  const postHistory = (body: any) =>
    request(app).post(`/api/clients/pcn/${pcnId}/history`).set("Authorization", bearer(token)).send(body);

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.TEST_DATABASE_URL =
      process.env.TEST_DATABASE_URL || process.env.DATABASE_URL ||
      "postgresql://postgres@localhost:5432/cps_test?schema=public";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    await setupTestDb();

    token = (await login("superadmin@coreprescribing.co.uk")).body.token;
    expect(token).toBeDefined();
    const icbId = idOf((await request(app).post("/api/clients/icb").set("Authorization", bearer(token)).send({ name: "CH Types ICB" })).body.icb);
    pcnId = idOf((await request(app).post("/api/clients/pcn").set("Authorization", bearer(token)).send({ name: "CH Types PCN", icb: icbId })).body.pcn);
    expect(pcnId).toBeTruthy();
  });

  afterAll(async () => { await prisma.$disconnect(); });

  it.each(SIX_TYPES)("accepts the specified entry type %s (201)", async (type) => {
    const res = await postHistory({ type, subject: `${type} entry` });
    expect(res.status).toBe(201);
    expect(res.body.log?.type).toBe(type);
  });

  it("rejects an unknown entry type (400 VALIDATION_ERROR)", async () => {
    const res = await postHistory({ type: "teleportation", subject: "bogus type" });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("VALIDATION_ERROR");
  });
});
