import dotenv from "dotenv";
dotenv.config();
import { jest } from "@jest/globals";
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
 * Storage client is mocked (jest.spyOn on storageService.deleteByUrl). cps_test only.
 */

const PAST = () => new Date(Date.now() - 86_400_000).toISOString();   // yesterday
const FUTURE = () => new Date(Date.now() + 31_536_000_000).toISOString(); // +1y
const idOf = (e: any) => String(e?._id ?? e?.id ?? "");
const URL1 = "http://localhost:5000/uploads/report-1.pdf";

const makeReport = (reportId: string, retainUntil: string, url = URL1) => ({
  reportId, month: 1, year: 2020, reportUrl: url, fileName: "r.pdf", retainUntil,
});

describe("Module 02 — §10.7 document retention purge", () => {
  let deleteSpy: any;

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.TEST_DATABASE_URL =
      process.env.TEST_DATABASE_URL || process.env.DATABASE_URL ||
      "postgresql://postgres@localhost:5432/cps_test?schema=public";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    await setupTestDb();
  });

  afterAll(async () => { await prisma.$disconnect(); });

  beforeEach(() => {
    deleteSpy = jest.spyOn(storageService, "deleteByUrl").mockResolvedValue(undefined);
  });
  afterEach(() => { deleteSpy.mockRestore(); });

  const newPcn = async (name: string, reportingArchive: any[] = []) => {
    const pcn = await (PCN as any).create({ name });
    const id = idOf(pcn);
    if (reportingArchive.length) await (PCN as any).findByIdAndUpdate(id, { reportingArchive });
    return id;
  };
  const archiveOf = async (id: string) => ((await (PCN as any).findById(id).lean())?.reportingArchive) || [];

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
