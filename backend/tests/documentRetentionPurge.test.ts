import dotenv from "dotenv";
dotenv.config();
import { jest } from "@jest/globals";
import request from "supertest";
import app from "../server.js";
import { prisma } from "../lib/prisma.js";
import { setupTestDb } from "../scripts/setup-test-db.js";
import PCN from "../models/PCN.js";
import storageService from "../services/storageService.js";
import { runDocumentRetentionPurge } from "../services/documentRetentionService.js";

/**
 * Module 02 — §10.7 document retention purge (runs inside the existing GDPR job).
 *  - eligible (retainUntil past) → storage delete + DB entry removed;
 *  - non-eligible (future)       → untouched;
 *  - missing object (not-found)  → entry still removed, no crash;
 *  - transient error then ok     → retried → purged;
 *  - persistent error            → entry KEPT + failed counted + run continues;
 *  - unrelated / future docs + user-anonymisation path unaffected.
 * Plus: the purge is GATED OFF by default inside the GDPR cron
 *  (DOCUMENT_RETENTION_PURGE_ENABLED) — off → no deletion attempted, user-anonymisation
 *  still runs; "true" (test only) → previous behaviour.
 * Storage client is mocked (jest.spyOn on storageService.deleteByUrl). cps_test only.
 */

const PAST = () => new Date(Date.now() - 86_400_000).toISOString();   // yesterday
const FUTURE = () => new Date(Date.now() + 31_536_000_000).toISOString(); // +1y
const idOf = (e: any) => String(e?._id ?? e?.id ?? "");
const URL1 = "http://localhost:5000/uploads/report-1.pdf";

const makeReport = (reportId: string, retainUntil: string, url = URL1) => ({
  reportId, month: 1, year: 2020, reportUrl: url, fileName: "r.pdf", retainUntil,
});

const newPcn = async (name: string, reportingArchive: any[] = []) => {
  const pcn = await (PCN as any).create({ name });
  const id = idOf(pcn);
  if (reportingArchive.length) await (PCN as any).findByIdAndUpdate(id, { reportingArchive });
  return id;
};
const archiveOf = async (id: string) => ((await (PCN as any).findById(id).lean())?.reportingArchive) || [];

beforeAll(async () => {
  process.env.NODE_ENV = "test";
  process.env.TEST_DATABASE_URL =
    process.env.TEST_DATABASE_URL || process.env.DATABASE_URL ||
    "postgresql://postgres@localhost:5432/cps_test?schema=public";
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  await setupTestDb();
});

afterAll(async () => { await prisma.$disconnect(); });

describe("Module 02 — §10.7 document retention purge", () => {
  let deleteSpy: any;

  beforeEach(() => {
    deleteSpy = jest.spyOn(storageService, "deleteByUrl").mockResolvedValue(undefined);
  });
  afterEach(() => { deleteSpy.mockRestore(); });

  it("purges an eligible document: storage delete called + entry removed", async () => {
    const id = await newPcn("Purge Eligible", [makeReport("r1", PAST())]);
    const summary = await runDocumentRetentionPurge({ silent: true });
    expect(deleteSpy).toHaveBeenCalledWith(URL1);
    expect(await archiveOf(id)).toHaveLength(0);
    expect(summary.purged).toBeGreaterThanOrEqual(1);
  });

  it("leaves a non-eligible (future) document untouched", async () => {
    const id = await newPcn("Keep Future", [makeReport("r2", FUTURE())]);
    await runDocumentRetentionPurge({ silent: true });
    expect(deleteSpy).not.toHaveBeenCalledWith(URL1);
    expect(await archiveOf(id)).toHaveLength(1);
  });

  it("removes the DB entry when the storage object is already missing (not-found)", async () => {
    deleteSpy.mockRejectedValue(Object.assign(new Error("Object not found"), { status: 404 }));
    const id = await newPcn("Missing Object", [makeReport("r3", PAST())]);
    const summary = await runDocumentRetentionPurge({ silent: true });
    expect(await archiveOf(id)).toHaveLength(0);
    expect(summary.skippedMissing).toBeGreaterThanOrEqual(1);
    expect(summary.failed).toBe(0);
  });

  it("retries a transient error then succeeds (purged)", async () => {
    let calls = 0;
    deleteSpy.mockImplementation(async () => {
      calls++;
      if (calls < 2) throw new Error("ETIMEDOUT transient");
      return undefined;
    });
    const id = await newPcn("Transient Retry", [makeReport("r4", PAST())]);
    await runDocumentRetentionPurge({ silent: true });
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(await archiveOf(id)).toHaveLength(0);
  });

  it("keeps the DB entry on persistent error, counts it, and continues", async () => {
    deleteSpy.mockRejectedValue(new Error("ECONNREFUSED persistent"));
    const failId = await newPcn("Persistent Fail", [makeReport("r5", PAST())]);
    const okId = await newPcn("Other OK", [makeReport("r6", FUTURE())]);

    const summary = await runDocumentRetentionPurge({ silent: true });

    expect(await archiveOf(failId)).toHaveLength(1); // kept for next run — no orphaning
    expect(summary.failed).toBeGreaterThanOrEqual(1);
    expect(await archiveOf(okId)).toHaveLength(1);    // unrelated future doc untouched
  });

  it("does not touch the user-anonymisation path (no users anonymised)", async () => {
    const before = await prisma.user.count({ where: { fullName: "Anonymised User" } });
    await runDocumentRetentionPurge({ silent: true });
    const after = await prisma.user.count({ where: { fullName: "Anonymised User" } });
    expect(after).toBe(before);
  });
});

describe("Module 02 — §10.7 document purge gate (OFF by default, inside GDPR cron)", () => {
  const originalCronSecret = process.env.CRON_SECRET;
  const originalFlag = process.env.DOCUMENT_RETENTION_PURGE_ENABLED;
  const testCronSecret = "cps_test_cron_secret_32_characters_ok_123";
  let deleteSpy: any;

  beforeAll(() => { process.env.CRON_SECRET = testCronSecret; });
  afterAll(() => {
    // #12: if CRON_SECRET was unset originally, DELETE it (assigning `undefined` would store
    // the literal string "undefined"); otherwise restore the original value.
    if (originalCronSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = originalCronSecret;
    if (originalFlag === undefined) delete process.env.DOCUMENT_RETENTION_PURGE_ENABLED;
    else process.env.DOCUMENT_RETENTION_PURGE_ENABLED = originalFlag;
  });

  beforeEach(() => {
    deleteSpy = jest.spyOn(storageService, "deleteByUrl").mockResolvedValue(undefined);
  });
  afterEach(() => { deleteSpy.mockRestore(); });

  const runCron = () =>
    request(app).post("/api/auth/cron/anonymise-leavers").set("Authorization", `Bearer ${testCronSecret}`);

  it("flag OFF: no document deletion attempted; expired entry kept; user-anonymisation still runs", async () => {
    delete process.env.DOCUMENT_RETENTION_PURGE_ENABLED; // default = off
    const id = await newPcn("Gate Off PCN", [makeReport("g1", PAST())]);

    const res = await runCron();

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    // user-anonymisation path still executed
    expect(res.body).toHaveProperty("anonymisedCount");
    expect(res.body).toHaveProperty("eligibleCount");
    // document purge was skipped — nothing deleted, entry untouched
    expect(res.body.documentPurge).toEqual({
      skipped: true,
      reason: "DOCUMENT_RETENTION_PURGE_ENABLED is not enabled",
    });
    expect(deleteSpy).not.toHaveBeenCalled();
    expect(await archiveOf(id)).toHaveLength(1);
  });

  it('flag "false" explicitly: still skipped (no deletion)', async () => {
    process.env.DOCUMENT_RETENTION_PURGE_ENABLED = "false";
    const id = await newPcn("Gate False PCN", [makeReport("g2", PAST())]);

    const res = await runCron();

    expect(res.status).toBe(200);
    expect(res.body.documentPurge?.skipped).toBe(true);
    expect(deleteSpy).not.toHaveBeenCalled();
    expect(await archiveOf(id)).toHaveLength(1);
  });

  it('flag "true" (test only): previous behaviour — expired document purged', async () => {
    process.env.DOCUMENT_RETENTION_PURGE_ENABLED = "true";
    const id = await newPcn("Gate On PCN", [makeReport("g3", PAST())]);

    const res = await runCron();

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.documentPurge?.skipped).toBeUndefined();
    expect(res.body.documentPurge).toHaveProperty("purged");
    expect(deleteSpy).toHaveBeenCalledWith(URL1);
    expect(await archiveOf(id)).toHaveLength(0);
  });
});
