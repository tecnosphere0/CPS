/**
 * services/documentRetentionService.ts — §10.7 document retention purge.
 *
 * Runs INSIDE the existing GDPR retention job (see cronAnonymiseLeavers) — it is
 * NOT a new scheduler. It purges client documents whose retention window has
 * expired (`retainUntil < now`, i.e. uploaded more than the 7-year policy ago),
 * reusing the codebase storage client (storageService) to remove the object
 * before clearing its metadata entry. Document-age based only; not keyed to any
 * user/leaver status.
 *
 * Safe order per document: delete storage object → then remove the DB entry.
 * Never removes a DB entry while its storage deletion is unresolved (no orphaning).
 * Idempotent: already-purged items are simply absent / already-missing.
 */
import PCN from "../models/PCN.js";
import Practice from "../models/Practice.js";
import storageService from "./storageService.js";

const MAX_DELETE_ATTEMPTS = 3;

export interface PurgeOptions {
  now?: number;              // injectable clock for tests
  silent?: boolean;
  storage?: Pick<typeof storageService, "deleteByUrl">; // injectable for tests
}

export interface PurgeSummary {
  scanned: number;        // document entries examined
  eligible: number;       // entries past retention
  purged: number;         // object deleted + entry removed
  skippedMissing: number; // object already gone + entry removed
  failed: number;         // storage deletion unresolved → entry kept
}

/** An error that means "object is already gone" — safe to clear the DB entry. */
function isAlreadyMissing(err: any): boolean {
  if (!err) return false;
  const status = err.status ?? err.statusCode ?? err.code;
  if (status === 404 || status === "404" || status === "NOT_FOUND" || status === "ENOENT") return true;
  return /not[\s_-]?found|no such file|does not exist|already (removed|deleted)/i.test(String(err.message || ""));
}

const urlOf = (entry: any): string => String(entry?.fileUrl || entry?.reportUrl || "");
const isEligible = (entry: any, now: number): boolean => {
  if (!entry?.retainUntil) return false;
  const t = new Date(entry.retainUntil).getTime();
  return !Number.isNaN(t) && t < now;
};

type DeleteResult = "deleted" | "missing" | "failed";

async function deleteObject(
  url: string,
  storage: Pick<typeof storageService, "deleteByUrl">
): Promise<DeleteResult> {
  if (!url) return "deleted"; // no object to remove → entry can be cleared
  let lastErr: any;
  for (let attempt = 1; attempt <= MAX_DELETE_ATTEMPTS; attempt++) {
    try {
      await storage.deleteByUrl(url);
      return "deleted";
    } catch (err) {
      if (isAlreadyMissing(err)) return "missing";
      lastErr = err;
      // transient — retry
    }
  }
  void lastErr;
  return "failed";
}

/**
 * Purge one document-array field on one entity. Returns the kept entries plus
 * running counts. Keeps any entry whose storage deletion failed (retry next run).
 */
async function purgeArray(
  entries: any[],
  now: number,
  storage: Pick<typeof storageService, "deleteByUrl">,
  summary: PurgeSummary
): Promise<{ kept: any[]; changed: boolean }> {
  if (!Array.isArray(entries) || entries.length === 0) return { kept: entries || [], changed: false };

  const kept: any[] = [];
  let changed = false;

  for (const entry of entries) {
    summary.scanned++;
    if (!isEligible(entry, now)) {
      kept.push(entry);
      continue;
    }
    summary.eligible++;
    const result = await deleteObject(urlOf(entry), storage);
    if (result === "failed") {
      summary.failed++;
      kept.push(entry); // leave in place; next run retries. No orphaning.
    } else {
      if (result === "deleted") summary.purged++;
      else summary.skippedMissing++;
      changed = true; // entry dropped
    }
  }

  return { kept, changed };
}

/**
 * Purge expired documents across PCN + Practice reportingArchive and
 * groupDocuments[].uploads. Called from the existing GDPR cron job.
 */
export async function runDocumentRetentionPurge(options: PurgeOptions = {}): Promise<PurgeSummary> {
  const now = options.now ?? Date.now();
  const storage = options.storage ?? storageService;
  const summary: PurgeSummary = { scanned: 0, eligible: 0, purged: 0, skippedMissing: 0, failed: 0 };

  const models = [PCN, Practice];
  for (const Model of models) {
    const records: any[] = await (Model as any).find({}).lean();
    for (const rec of records) {
      const update: any = {};

      const archive = await purgeArray(rec.reportingArchive, now, storage, summary);
      if (archive.changed) update.reportingArchive = archive.kept;

      if (Array.isArray(rec.groupDocuments) && rec.groupDocuments.length) {
        let groupsChanged = false;
        const nextGroups = [];
        for (const g of rec.groupDocuments) {
          const res = await purgeArray(g?.uploads, now, storage, summary);
          if (res.changed) {
            groupsChanged = true;
            nextGroups.push({ ...g, uploads: res.kept });
          } else {
            nextGroups.push(g);
          }
        }
        if (groupsChanged) update.groupDocuments = nextGroups;
      }

      if (Object.keys(update).length) {
        await (Model as any).findByIdAndUpdate(String(rec._id), update);
      }
    }
  }

  if (!options.silent) {
    console.log(
      `[DOC RETENTION PURGE] scanned=${summary.scanned} eligible=${summary.eligible} ` +
      `purged=${summary.purged} skippedMissing=${summary.skippedMissing} failed=${summary.failed}`
    );
  }

  return summary;
}

export default runDocumentRetentionPurge;
