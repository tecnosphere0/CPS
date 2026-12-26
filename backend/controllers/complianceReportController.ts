/**
 * controllers/complianceReportController.ts: the compliance list, report, export and expiry view (CMP 09), the uploads
 * that wait for a review (CMP 02) and the chase list (CMP 12). The routes check the role; lib/complianceReport.ts
 * gives an ops_manager their own staff only.
 */
import { Request, Response } from "express";
import { asyncHandler } from "../lib/asyncHandler.js";
import { chaseList, complianceList, complianceReport, expiryBands, filterOptions, reviewQueue } from "../lib/complianceReport.js";
import { reportCsv, reportPdf } from "../lib/complianceReportExport.js";
import { logAudit } from "../middleware/auditLogger.js";

const userOf = (req: Request): any => (req as any).user;
const filtersOf = (req: Request): any => req.query;

/** GET /filters: what the filters of the screens can be set to. */
export const listFilterOptions = asyncHandler(async (req, res) => { res.json(await filterOptions(userOf(req))); });

/** GET /clinicians: percentage per clinician. */
export const listClinicianCompliance = asyncHandler(async (req, res) => {
  const clinicians = await complianceList(userOf(req), filtersOf(req));
  res.json({ clinicians, total: clinicians.length });
});

/** GET /expiry: the documents that have expired or expire within 30 days, in bands. */
export const listExpiryBands = asyncHandler(async (req, res) => { res.json({ bands: await expiryBands(userOf(req), filtersOf(req)) }); });

/** GET /report: who is fully compliant, who is not and why, and the overall percentage. */
export const getComplianceReport = asyncHandler(async (req, res) => { res.json(await complianceReport(userOf(req), filtersOf(req))); });

/** GET /report/export?format=csv|pdf: the same report as a file. */
export const exportComplianceReport = asyncHandler(async (req: Request, res: Response) => {
  const { format, ...filters } = filtersOf(req);
  const report = await complianceReport(userOf(req), filters);
  const file = format === "pdf" ? await reportPdf(report) : reportCsv(report);
  await logAudit(req as any, "EXPORT_COMPLIANCE_REPORT", "Compliance", {
    detail: `Exported the compliance report of ${report.totalClinicians} clinicians as ${format.toUpperCase()}`,
    after: { format, filters: report.filters, clinicians: report.totalClinicians },
  });
  res.setHeader("Content-Type", format === "pdf" ? "application/pdf" : "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="compliance-report-${report.asOf}.${format}"`);
  res.setHeader("Cache-Control", "no-store");
  res.send(file);
});

/** GET /review-queue: the uploads that wait for a decision. */
export const listReviewQueue = asyncHandler(async (req, res) => {
  const documents = await reviewQueue(userOf(req), filtersOf(req));
  res.json({ documents, total: documents.length });
});

/** GET /chase-list: the documents with "no file on record". */
export const complianceChaseList = asyncHandler(async (req, res) => {
  const documents = await chaseList(userOf(req), filtersOf(req));
  res.json({ documents, total: documents.length });
});
