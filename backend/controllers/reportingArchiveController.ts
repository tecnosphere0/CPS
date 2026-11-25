/**
 * reportingArchiveController.js
 *
 * ✅ UPDATED: File uploads now use "frontend-to-Supabase" pattern.
 *    POST handler receives plain JSON body:
 *      { fileUrl, fileName, mimeType, fileSize, month, year, notes }
 *    No multer / no FormData. Remove upload.single("file") from this route.
 *
 * Routes:
 *   GET    /api/clients/:entityType/:entityId/reporting-archive
 *   POST   /api/clients/:entityType/:entityId/reporting-archive
 *   DELETE /api/clients/:entityType/:entityId/reporting-archive/:reportId
 */

import { Request, Response, NextFunction } from "express";
import PCN from "../models/PCN.js";
import Practice from "../models/Practice.js";
import { logAudit } from "../middleware/auditLogger.js";
import { isValidId } from "../lib/ids.js";
import { saveMonthlyReport } from "../services/monthlyReportService.js";

/* ── helpers ─────────────────────────────────────────────────────── */
function normalizeEntityType(entityType: string = "") {
  const t = String(entityType).toLowerCase();
  if (t === "pcn") return "PCN";
  if (t === "practice") return "Practice";
  return null;
}

function getModel(entityType: string) {
  if (entityType === "PCN") return PCN;
  if (entityType === "Practice") return Practice;
  throw new Error("Invalid entityType");
}

/* ── GET all reports ─────────────────────────────────────────────── */
export const getReportingArchive = async (req: Request, res: Response, next: NextFunction) => {
  try {
    // @ts-ignore
    const normalizedType = normalizeEntityType(req.params.entityType);
    if (!normalizedType) return res.status(400).json({ message: "Invalid entityType" });
    if (!isValidId(String(req.params.entityId || "")))
      return res.status(400).json({ message: "Invalid entity ID" });

    const Model = getModel(normalizedType);
    const entity: any = await Model.findById(req.params.entityId).select("name reportingArchive").lean();
    if (!entity) return res.status(404).json({ message: `${normalizedType} not found` });

    const archive = (entity.reportingArchive || [])
      .slice()
      .sort((a: any, b: any) => {
        if (b.year !== a.year) return b.year - a.year;
        return b.month - a.month;
      });

    return res.json({ archive, total: archive.length, entityName: entity.name });
  } catch (err: any) {
    console.error("getReportingArchive ERROR:", err.message);
    return res.status(500).json({ message: "Failed to fetch reporting archive" });
  }
};

/* ── POST add report ─────────────────────────────────────────────── */
export const addToReportingArchive = async (req: Request, res: Response, next: NextFunction) => {
  try {
    // @ts-ignore
    const normalizedType = normalizeEntityType(req.params.entityType);
    if (!normalizedType) return res.status(400).json({ message: "Invalid entityType" });
    if (!isValidId(String(req.params.entityId || "")))
      return res.status(400).json({ message: "Invalid entity ID" });

    const { fileUrl, fileName, mimeType, fileSize, month, year, notes } = req.body;

    if (!month || !year) {
      return res.status(400).json({ message: "month and year are required" });
    }
    if (!fileUrl) {
      return res.status(400).json({ message: "fileUrl is required" });
    }
    if (!fileName) {
      return res.status(400).json({ message: "fileName is required" });
    }

    const monthNum = Number(month);
    const yearNum  = Number(year);

    // Save to the archive AND create the starred contact-history entry (CLI 11 hook).
    await saveMonthlyReport({
      entityType: normalizedType,
      entityId:   String(req.params.entityId),
      fileUrl,
      fileName,
      mimeType,
      fileSize,
      month,
      year,
      notes,
      userId:     (req as any).user?._id || null,
    });

    await logAudit(req as any, "REPORT_UPLOAD", "ReportingArchive", {
      // @ts-ignore
      resourceId: req.params.entityId,
      detail: `${normalizedType} monthly report uploaded (${monthNum}/${yearNum}): ${fileName}`,
      after: { entityType: normalizedType, entityId: req.params.entityId, month: monthNum, year: yearNum },
    });

    const Model = getModel(normalizedType);
    const updated: any = await Model.findById(req.params.entityId).select("name reportingArchive").lean();
    const archive = (updated.reportingArchive || [])
      .slice()
      .sort((a: any, b: any) => {
        if (b.year !== a.year) return b.year - a.year;
        return b.month - a.month;
      });

    return res.status(201).json({
      message: "Report uploaded successfully",
      archive,
      total: archive.length,
      entityName: updated.name,
    });
  } catch (err: any) {
    console.error("addToReportingArchive ERROR:", err.message, err.stack);
    if (err?.statusCode) return res.status(err.statusCode).json({ message: err.message });
    return res.status(500).json({ message: "Failed to upload report" });
  }
};

/* ── DELETE remove report ────────────────────────────────────────── */
export const deleteFromReportingArchive = async (req: Request, res: Response, next: NextFunction) => {
  try {
    // @ts-ignore
    const normalizedType = normalizeEntityType(req.params.entityType);
    if (!normalizedType) return res.status(400).json({ message: "Invalid entityType" });
    if (!isValidId(String(req.params.entityId || "")))
      return res.status(400).json({ message: "Invalid entity ID" });

    const { reportId } = req.params;
    if (!reportId) return res.status(400).json({ message: "reportId is required" });

    const Model = getModel(normalizedType);
    const entity: any = await Model.findById(req.params.entityId).lean();
    if (!entity) return res.status(404).json({ message: `${normalizedType} not found` });

    const archive = entity.reportingArchive || [];
    const reportEntry = archive.find((r: any) => String(r.reportId || r._id) === String(reportId));
    if (!reportEntry) return res.status(404).json({ message: "Report not found in archive" });

    await Model.findByIdAndUpdate(
      req.params.entityId,
      { $pull: { reportingArchive: { reportId: reportId } } as any },
      { runValidators: false }
    );

    await logAudit(req as any, "REPORT_DELETE", "ReportingArchive", {
      // @ts-ignore
      resourceId: req.params.entityId,
      detail: `${normalizedType} monthly report deleted (${reportEntry.month}/${reportEntry.year}): ${reportEntry.fileName}`,
    });

    const updated: any = await Model.findById(req.params.entityId).select("name reportingArchive").lean();
    const updatedArchive = (updated.reportingArchive || [])
      .slice()
      .sort((a: any, b: any) => {
        if (b.year !== a.year) return b.year - a.year;
        return b.month - a.month;
      });

    return res.json({
      message: "Report deleted successfully",
      archive: updatedArchive,
      total: updatedArchive.length,
    });
  } catch (err: any) {
    console.error("deleteFromReportingArchive ERROR:", err.message);
    return res.status(500).json({ message: "Failed to delete report" });
  }
};
