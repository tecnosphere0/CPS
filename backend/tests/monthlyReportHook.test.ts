import dotenv from "dotenv";
dotenv.config();
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";
import { saveMonthlyReport } from "../services/monthlyReportService.js";
import ContactHistory from "../models/ContactHistory.js";

/**
 * Module 02 / CLI 11 — monthly-report archive + star hook (for Module 13).
 *  - POST /pcn/:id/reporting-archive (JSON fileUrl/metadata) saves to reportingArchive
 *    AND creates a STARRED "report" contact-history entry;
 *  - the in-process service hook does the same;
 *  - write RBAC enforced (finance blocked → 403). cps_test only.
 */

const testPassword = process.env.TEST_PASSWORD;
if (!testPassword) throw new Error("TEST_PASSWORD environment variable is required for tests");

const bearer = (t: string) => `Bearer ${t}`;
const idOf = (e: any) => String(e?._id ?? e?.id ?? "");

const EMAILS: Record<string, string> = {
  super_admin: "superadmin@coreprescribing.co.uk",
  finance: "finance@coreprescribing.co.uk",
};

describe("Module 02 / CLI 11 — monthly-report archive + star hook", () => {
  const tok: Record<string, string> = {};
  let pcnId = "";

  const login = (email: string) => request(app).post("/api/auth/login").send({ email, password: testPassword });
  const postReport = (token: string, body: any) =>
    request(app).post(`/api/clients/pcn/${pcnId}/reporting-archive`).set("Authorization", bearer(token)).send(body);
  const getArchive = () =>
    request(app).get(`/api/clients/pcn/${pcnId}/reporting-archive`).set("Authorization", bearer(tok.super_admin));
  const getStarredHistory = () =>
    request(app).get(`/api/clients/pcn/${pcnId}/history`).query({ starred: "true" }).set("Authorization", bearer(tok.super_admin));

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
    const icbId = idOf((await request(app).post("/api/clients/icb").set("Authorization", bearer(tok.super_admin)).send({ name: "Report Hook ICB" })).body.icb);
    pcnId = idOf((await request(app).post("/api/clients/pcn").set("Authorization", bearer(tok.super_admin)).send({ name: "Report Hook PCN", icb: icbId })).body.pcn);
    expect(pcnId).toBeTruthy();
  });

  afterAll(async () => { await prisma.$disconnect(); });

  it("endpoint: saves the report to the archive AND creates a starred history entry", async () => {
    const body = {
      fileUrl: "http://localhost:5000/uploads/monthly-report-03-2026.pdf",
      fileName: "monthly-report-03-2026.pdf",
      mimeType: "application/pdf",
      fileSize: 12345,
      month: 3,
      year: 2026,
      notes: "March 2026 monthly report",
    };
    const res = await postReport(tok.super_admin, body);
    expect(res.status).toBe(201);

    // 1) saved to the reporting archive
    const archive = (await getArchive()).body.archive || [];
    const saved = archive.find((r: any) => r.month === 3 && r.year === 2026);
    expect(saved).toBeTruthy();
    expect(saved.reportUrl).toBe(body.fileUrl);

    // 2) a STARRED "report" contact-history entry was created
    const logs = (await getStarredHistory()).body.logs || [];
    const starredReport = logs.find((l: any) => l.type === "report" && l.subject === "Monthly Report — 03/2026");
    expect(starredReport).toBeTruthy();
    expect(starredReport.starred).toBe(true);
  });

  it("service hook: saves to archive and creates a starred history entry in-process", async () => {
    const result = await saveMonthlyReport({
      entityType: "PCN",
      entityId: pcnId,
      fileUrl: "http://localhost:5000/uploads/monthly-report-04-2026.pdf",
      fileName: "monthly-report-04-2026.pdf",
      month: 4,
      year: 2026,
      notes: "April 2026",
      userId: null,
    });
    expect(result.entityType).toBe("PCN");
    expect(result.report.month).toBe(4);
    expect(result.historyId).toBeTruthy();

    const entry: any = await (ContactHistory as any).findById(result.historyId).lean();
    expect(entry).toBeTruthy();
    expect(entry.type).toBe("report");
    expect(entry.starred).toBe(true);
    expect(entry.subject).toBe("Monthly Report — 04/2026");
  });

  it("service hook: unknown entity → 404-typed error", async () => {
    await expect(
      saveMonthlyReport({
        entityType: "PCN",
        entityId: "00000000-0000-0000-0000-000000000000",
        fileUrl: "http://localhost:5000/uploads/x.pdf",
        fileName: "x.pdf",
        month: 5,
        year: 2026,
      })
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it("RBAC: finance cannot save a monthly report (403)", async () => {
    const res = await postReport(tok.finance, {
      fileUrl: "http://localhost:5000/uploads/blocked.pdf",
      fileName: "blocked.pdf",
      month: 6,
      year: 2026,
    });
    expect(res.status).toBe(403);
  });
});
