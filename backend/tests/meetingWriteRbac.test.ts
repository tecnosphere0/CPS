import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";

/**
 * Module 02 / §10.3 — meeting writes follow the client-management ownership matrix.
 *  POST /api/clients/pcn/:id/meetings: sa/dir full-manage (200), ops_manager only
 *  their OWN PCN (own 200 / other-ops 403), finance & compliance_training blocked (403).
 * cps_test only.
 */

const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD environment variable is required for tests");

const bearer = (t: string) => `Bearer ${t}`;
const idOf = (e: any) => String(e?._id ?? e?.id ?? "");

const EMAILS: Record<string, string> = {
  super_admin: "superadmin@coreprescribing.co.uk",
  director: "director@coreprescribing.co.uk",
  ops_manager: "ops@coreprescribing.co.uk",
  finance: "finance@coreprescribing.co.uk",
  compliance_training: "training@coreprescribing.co.uk",
};

describe("Module 02 / §10.3 — meeting write ownership gating", () => {
  const tok: Record<string, string> = {};
  let saPcnId = "";   // owned by super_admin
  let opsPcnId = "";  // owned by ops_manager

  const login = (email: string) => request(app).post("/api/auth/login").send({ email, password: testPassword });
  const createPcn = (token: string, name: string) =>
    request(app).post("/api/clients/pcn").set("Authorization", bearer(token)).send({ name });
  const postMeeting = (token: string, pcnId: string) =>
    request(app).post(`/api/clients/pcn/${pcnId}/meetings`).set("Authorization", bearer(token))
      .send({ month: "Jan-2026", type: "monthly_review", date: "2026-01-15" });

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
    saPcnId = idOf((await createPcn(tok.super_admin, "SA Meeting PCN")).body.pcn);
    opsPcnId = idOf((await createPcn(tok.ops_manager, "Ops Meeting PCN")).body.pcn);
    expect(saPcnId).toBeTruthy();
    expect(opsPcnId).toBeTruthy();
  });

  afterAll(async () => { await prisma.$disconnect(); });

  it("super_admin can write a meeting (200)", async () => {
    expect((await postMeeting(tok.super_admin, saPcnId)).status).toBe(200);
  });

  it("director can write a meeting on any PCN (200)", async () => {
    expect((await postMeeting(tok.director, saPcnId)).status).toBe(200);
  });

  it("ops_manager can write a meeting on a PCN they OWN (200)", async () => {
    expect((await postMeeting(tok.ops_manager, opsPcnId)).status).toBe(200);
  });

  it("ops_manager is refused on a PCN owned by someone else (403)", async () => {
    expect((await postMeeting(tok.ops_manager, saPcnId)).status).toBe(403);
  });

  it("finance is refused meeting writes (403)", async () => {
    expect((await postMeeting(tok.finance, saPcnId)).status).toBe(403);
  });

  it("compliance_training is refused meeting writes (403)", async () => {
    expect((await postMeeting(tok.compliance_training, saPcnId)).status).toBe(403);
  });
});
