/**
 * controllers/complianceReportController.ts: the compliance list and report (CMP 05, CMP 09), and the chase list (CMP 12).
 */
import { Request, Response, NextFunction } from "express";
import Clinician from "../models/Clinician.js";
import User from "../models/User.js";
import { activeCatalogue, documentsByClinician, evaluateCompliance, percentageOf, statusOn } from "../lib/clinicianCompliance.js";
import { complianceRole, isOwnStaff } from "../lib/complianceAccess.js";

/** The active clinicians this user may see, narrowed by the query. */
async function visibleClinicians(req: Request) {
  const user = (req as any).user;
  const { opsManager, clinicianType, search } = req.query as Record<string, string | undefined>;
  const [clinicians, users] = await Promise.all([(Clinician as any).find({}).lean(), (User as any).find({}).lean()]);
  const names = new Map<string, string>(users.map((u: any) => [String(u._id), u.fullName || u.name || ""]));
  return clinicians
    .filter((c: any) => c.isActive !== false && c.status !== "inactive")
    .filter((c: any) => complianceRole(user) !== "ops_manager" || isOwnStaff(c, user))
    .filter((c: any) => !opsManager || String(c.opsLead ?? "") === opsManager)
    .filter((c: any) => !clinicianType || String(c.clinicianType).toLowerCase() === clinicianType.toLowerCase())
    .filter((c: any) => !search || String(c.fullName).toLowerCase().includes(search.toLowerCase()))
    .sort((a: any, b: any) => String(a.fullName).localeCompare(String(b.fullName)))
    .map((c: any) => ({
      _id: c._id, fullName: c.fullName, clinicianType: c.clinicianType,
      opsLead: c.opsLead ?? null, opsLeadName: names.get(String(c.opsLead)) ?? "",
    }));
}

/** The same clinicians, each with their compliance. */
async function complianceRows(req: Request) {
  const [clinicians, docsOf, catalogue] = await Promise.all([visibleClinicians(req), documentsByClinician(), activeCatalogue()]);
  const now = Date.now();
  return clinicians.map((c: any) => ({ ...c, ...evaluateCompliance(c.clinicianType, docsOf.get(String(c._id)) ?? [], catalogue, now) }));
}

/** GET /clinicians: percentage per clinician. */
export const listClinicianCompliance = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const clinicians = (await complianceRows(req)).map(({ shortfalls, ...row }: any) => row);
    res.json({ clinicians, total: clinicians.length });
  } catch (err) {
    next(err);
  }
};

/** GET /report: who is fully compliant, who is not and why, and the overall percentage. */
export const complianceReport = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const rows = await complianceRows(req);
    const sum = (field: string) => rows.reduce((n: number, r: any) => n + r[field], 0);
    const compliant = rows.filter((r: any) => r.shortfalls.length === 0);
    const notCompliant = rows.filter((r: any) => r.shortfalls.length > 0);
    res.json({
      overallPercentage: rows.length ? percentageOf(sum("valid"), sum("required")) : 0,
      totalClinicians: rows.length,
      fullyCompliantCount: compliant.length,
      notCompliantCount: notCompliant.length,
      fullyCompliant: compliant,
      notCompliant,
    });
  } catch (err) {
    next(err);
  }
};

/**
 * GET /chase-list: the documents with "no file on record", soonest expiry first. One whose file has since been
 * approved as another upload is no longer chased.
 */
export const complianceChaseList = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const [clinicians, docsOf] = await Promise.all([visibleClinicians(req), documentsByClinician()]);
    const documents = clinicians.flatMap((c: any) => {
      const docs = docsOf.get(String(c._id)) ?? [];
      const hasFile = (doc: any) => docs.some((d) => d.fileUrl && d.catalogueId === doc.catalogueId && statusOn(d) === "approved");
      return docs.filter((d) => d.noFileOnRecord && !hasFile(d)).map((d) => ({
        docId: d._id, catalogueId: d.catalogueId, document: d.docName, status: statusOn(d), expiryDate: d.expiryDate,
        clinicianId: c._id, clinicianName: c.fullName, clinicianType: c.clinicianType, opsLeadName: c.opsLeadName,
      }));
    });
    const last = "9999-12-31";
    documents.sort((a: any, b: any) => (a.expiryDate ?? last).localeCompare(b.expiryDate ?? last) || a.clinicianName.localeCompare(b.clinicianName));
    res.json({ documents, total: documents.length });
  } catch (err) {
    next(err);
  }
};
