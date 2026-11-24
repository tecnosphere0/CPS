import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";

/**
 * Module 02 — §10.7 document repository rules + retention.
 *  - allowed type + ≤25MB accepted; disallowed type / oversize → 400 VALIDATION_ERROR;
 *  - upload is a MANAGE action (§10.3): sa/dir/ops-own 200, other-ops 403,
 *    finance upload 403 but GET 200, compliance_training 403;
 *  - each saved report/document carries a retainUntil aligned to the 7-year policy.
 * Exercised via the monthly-report archive (pcn). cps_test only.
 */

const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD environment variable is required for tests");

const bearer = (t: string) => `Bearer ${t}`;
const idOf = (e: any) => String(e?._id ?? e?.id ?? "");
const MB = 1024 * 1024;

const EMAILS: Record<string, string> = {
  super_admin: "superadmin@coreprescribing.co.uk",
  director: "director@coreprescribing.co.uk",
  ops_manager: "ops@coreprescribing.co.uk",
  finance: "finance@coreprescribing.co.uk",
  compliance_training: "training@coreprescribing.co.uk",
};

const validReport = (over: Record<string, any> = {}) => ({
  fileUrl: "https://storage.example/report.pdf",
  fileName: "report.pdf",
  mimeType: "application/pdf",
  fileSize: 2 * MB,
  month: 4,
  year: 2026,
  ...over,
});

describe("Module 02 — §10.7 document repository", () => {
  const tok: Record<string, string> = {};
  let saPcnId = "";

  const login = (email: string) =>
    request(app).post("/api/auth/login").send({ email, password: testPassword });
  const createPcn = (token: string, name: string) =>
    request(app).post("/api/clients/pcn").set("Authorization", bearer(token)).send({ name });
  const postReport = (token: string, pcnId: string, body: any) =>
    request(app).post(`/api/clients/pcn/${pcnId}/reporting-archive`).set("Authorization", bearer(token)).send(body);
  const getArchive = (token: string, pcnId: string) =>
    request(app).get(`/api/clients/pcn/${pcnId}/reporting-archive`).set("Authorization", bearer(token));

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
    saPcnId = idOf((await createPcn(tok.super_admin, "Doc Repo PCN")).body.pcn);
    expect(saPcnId).toBeTruthy();
  });

  afterAll(async () => { await prisma.$disconnect(); });

  // ── Type + size validation ───────────────────────────────────────────────────
  it("accepts an allowed type within 25MB (201) and stamps retainUntil", async () => {
    const res = await postReport(tok.super_admin, saPcnId, validReport());
    expect(res.status).toBe(201);
    const entry = (res.body.archive || []).find((r: any) => r.month === 4 && r.year === 2026);
    expect(entry).toBeDefined();
    expect(entry.retainUntil).toBeTruthy();
    // retainUntil must be in the future (≈7 years out).
    expect(new Date(entry.retainUntil).getTime()).toBeGreaterThan(Date.now());
  });

  it("rejects a disallowed file type (400 VALIDATION_ERROR)", async () => {
    const res = await postReport(tok.super_admin, saPcnId, validReport({ fileName: "malware.exe", mimeType: "application/octet-stream" }));
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("VALIDATION_ERROR");
  });

  it("rejects an oversize file over 25MB (400 VALIDATION_ERROR)", async () => {
    const res = await postReport(tok.super_admin, saPcnId, validReport({ fileSize: 26 * MB }));
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("VALIDATION_ERROR");
  });

  it("rejects a disallowed MIME type (400 VALIDATION_ERROR)", async () => {
    const res = await postReport(tok.super_admin, saPcnId, validReport({ mimeType: "text/html" }));
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("VALIDATION_ERROR");
  });

  // ── Upload RBAC (§10.3 manage matrix) ────────────────────────────────────────
  it("allows director to upload (201)", async () => {
    const res = await postReport(tok.director, saPcnId, validReport({ month: 5 }));
    expect(res.status).toBe(201);
  });

  it("allows ops_manager to upload to a PCN they own (201)", async () => {
    const ownPcnId = idOf((await createPcn(tok.ops_manager, "Ops Own Doc PCN")).body.pcn);
    const res = await postReport(tok.ops_manager, ownPcnId, validReport({ month: 6 }));
    expect(res.status).toBe(201);
  });

  it("denies ops_manager uploading to a PCN owned by someone else (403)", async () => {
    const res = await postReport(tok.ops_manager, saPcnId, validReport({ month: 7 }));
    expect(res.status).toBe(403);
  });

  it("denies finance from uploading (403) but allows finance to read the archive (200)", async () => {
    const up = await postReport(tok.finance, saPcnId, validReport({ month: 8 }));
    expect(up.status).toBe(403);
    const get = await getArchive(tok.finance, saPcnId);
    expect(get.status).toBe(200);
  });

  it("denies compliance_training on both upload (403) and read (403)", async () => {
    const up = await postReport(tok.compliance_training, saPcnId, validReport({ month: 9 }));
    expect(up.status).toBe(403);
    const get = await getArchive(tok.compliance_training, saPcnId);
    expect(get.status).toBe(403);
  });
});
