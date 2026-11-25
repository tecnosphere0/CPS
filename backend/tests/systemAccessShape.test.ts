import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";

/**
 * Module 02 / §10.2 — system-access validated shape { system, accessLevel, status, notes }.
 *  - valid item accepted; missing `system` → 400 VALIDATION_ERROR;
 *  - legacy `code` surfaces as `accessLevel` (backward-compat mapping);
 *  - RBAC unchanged (practice update stays on the ownership guard). cps_test only.
 */

const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD environment variable is required for tests");

const bearer = (t: string) => `Bearer ${t}`;
const idOf = (e: any) => String(e?._id ?? e?.id ?? "");

const EMAILS: Record<string, string> = {
  super_admin: "superadmin@coreprescribing.co.uk",
  finance: "finance@coreprescribing.co.uk",
};

describe("Module 02 / §10.2 — system-access validated shape", () => {
  const tok: Record<string, string> = {};
  let practiceId = "";

  const login = (email: string) => request(app).post("/api/auth/login").send({ email, password: testPassword });
  const putPractice = (token: string, body: any) =>
    request(app).put(`/api/clients/practice/${practiceId}`).set("Authorization", bearer(token)).send(body);
  const getPractice = () =>
    request(app).get(`/api/clients/practice/${practiceId}`).set("Authorization", bearer(tok.super_admin));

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
    const icbId = idOf((await request(app).post("/api/clients/icb").set("Authorization", bearer(tok.super_admin)).send({ name: "SAcc ICB" })).body.icb);
    const pcnId = idOf((await request(app).post("/api/clients/pcn").set("Authorization", bearer(tok.super_admin)).send({ name: "SAcc PCN", icb: icbId })).body.pcn);
    practiceId = idOf((await request(app).post("/api/clients/practice").set("Authorization", bearer(tok.super_admin)).send({ name: "SAcc Practice", pcn: pcnId })).body.practice);
    expect(practiceId).toBeTruthy();
  });

  afterAll(async () => { await prisma.$disconnect(); });

  it("accepts a valid system-access item and persists the approved shape", async () => {
    const res = await putPractice(tok.super_admin, {
      systemAccess: [{ system: "EMIS", accessLevel: "full", status: "active", notes: "primary system" }],
    });
    expect(res.status).toBe(200);
    const get = await getPractice();
    const item = (get.body.practice.systemAccess || [])[0];
    expect(item.system).toBe("EMIS");
    expect(item.accessLevel).toBe("full");
    expect(item.status).toBe("active");
    expect(item.notes).toBe("primary system");
  });

  it("rejects an item with no `system` (400 VALIDATION_ERROR)", async () => {
    const res = await putPractice(tok.super_admin, { systemAccess: [{ accessLevel: "read" }] });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("VALIDATION_ERROR");
  });

  it("maps a legacy `code` to `accessLevel` (backward-compat)", async () => {
    const res = await putPractice(tok.super_admin, {
      systemAccess: [{ system: "SystmOne", code: "RW123" }],
    });
    expect(res.status).toBe(200);
    const get = await getPractice();
    const item = (get.body.practice.systemAccess || [])[0];
    expect(item.system).toBe("SystmOne");
    expect(item.accessLevel).toBe("RW123");
  });

  it("does not let an explicit accessLevel be overwritten by legacy code", async () => {
    const res = await putPractice(tok.super_admin, {
      systemAccess: [{ system: "ICE", code: "legacy", accessLevel: "admin" }],
    });
    expect(res.status).toBe(200);
    const item = ((await getPractice()).body.practice.systemAccess || [])[0];
    expect(item.accessLevel).toBe("admin");
  });

  it("RBAC unchanged: finance cannot update the practice (403)", async () => {
    const res = await putPractice(tok.finance, { systemAccess: [{ system: "EMIS" }] });
    expect(res.status).toBe(403);
  });
});
