/**
 * services/monthlyReportService.ts — §10.7 / CLI 11 monthly-report hook (Module 02).
 *
 * The monthly report CONTENT is produced in Module 13. This Module-02 hook takes a
 * produced report (fileUrl + metadata for a PCN/Practice + month/year) and:
 *   1. saves it to that entity's reportingArchive (retention-tagged), and
 *   2. writes a STARRED contact-history entry (type "report") for it.
 * It does NOT generate report content. It is the single in-process path used by both
 * the reporting-archive endpoint and any Module-13 caller.
 */
import PCN from "../models/PCN.js";
import Practice from "../models/Practice.js";
import ContactHistory from "../models/ContactHistory.js";
import { createId } from "../lib/ids.js";
import { computeRetainUntil } from "../lib/documentPolicy.js";

export interface SaveMonthlyReportInput {
  entityType: string;            // "PCN" | "Practice" (case-insensitive)
  entityId: string;
  fileUrl: string;
  fileName: string;
  mimeType?: string;
  fileSize?: number;
  month: number | string;
  year: number | string;
  notes?: string;
  userId?: string | null;        // acting user for attribution
}

export interface SaveMonthlyReportResult {
  entityType: string;            // normalized "PCN" | "Practice"
  report: Record<string, any>;   // the archive entry that was pushed
  historyId: string;             // id of the starred contact-history entry
}

/** Raise a typed error the caller can map to an HTTP status. */
function fail(message: string, statusCode: number): never {
  const err: any = new Error(message);
  err.statusCode = statusCode;
  throw err;
}

function normalizeEntityType(entityType = ""): "PCN" | "Practice" | null {
  const t = String(entityType).trim().toLowerCase();
  if (t === "pcn") return "PCN";
  if (t === "practice") return "Practice";
  return null;
}

function getModel(entityType: "PCN" | "Practice") {
  return entityType === "PCN" ? PCN : Practice;
}

/**
 * Save a produced monthly report to the archive + create a starred history entry.
 * Validates input and the target entity's existence; throws typed (statusCode) errors.
 */
export async function saveMonthlyReport(input: SaveMonthlyReportInput): Promise<SaveMonthlyReportResult> {
  const normalizedType = normalizeEntityType(input.entityType);
  if (!normalizedType) fail("Invalid entityType", 400);

  const monthNum = Number(input.month);
  const yearNum = Number(input.year);
  if (!input.fileUrl) fail("fileUrl is required", 400);
  if (!input.fileName) fail("fileName is required", 400);
  if (Number.isNaN(monthNum) || monthNum < 1 || monthNum > 12) fail("month must be between 1 and 12", 400);
  if (Number.isNaN(yearNum) || yearNum < 2000 || yearNum > 2100) fail("year is invalid", 400);

  const Model = getModel(normalizedType);
  const entity = await (Model as any).findById(input.entityId).lean();
  if (!entity) fail(`${normalizedType} not found`, 404);

  const uploadedAt = new Date();
  const notes = input.notes?.trim() || "";

  const report = {
    reportId: createId(),
    month: monthNum,
    year: yearNum,
    fileName: input.fileName,
    reportUrl: input.fileUrl,
    mimeType: input.mimeType || "",
    fileSize: input.fileSize || 0,
    notes,
    uploadedAt,
    uploadedBy: input.userId || null,
    starred: false,
    // §10.7 — retention aligned to the 7-year leaver-anonymisation policy.
    retainUntil: computeRetainUntil(uploadedAt),
  };

  await (Model as any).findByIdAndUpdate(
    input.entityId,
    { $push: { reportingArchive: report } },
    { new: true, runValidators: false }
  );

  const history: any = await (ContactHistory as any).create({
    entityType: normalizedType,
    entityId: input.entityId,
    type: "report",
    subject: `Monthly Report — ${String(monthNum).padStart(2, "0")}/${yearNum}`,
    notes,
    date: uploadedAt,
    time: uploadedAt.toTimeString().slice(0, 5),
    starred: true,
    createdBy: input.userId || null,
    attachments: [{ fileName: report.fileName, fileUrl: report.reportUrl, mimeType: report.mimeType, fileSize: report.fileSize }],
  });

  return {
    entityType: normalizedType,
    report,
    historyId: String(history?._id ?? history?.id ?? ""),
  };
}

export default saveMonthlyReport;
