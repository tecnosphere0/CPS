/**
 * controllers/complianceReportController.ts: the compliance list and report (CMP 05, CMP 09).
 */
import { Request, Response, NextFunction } from "express";
import Clinician from "../models/Clinician.js";
import ClinicianComplianceDoc from "../models/ClinicianComplianceDoc.js";
import User from "../models/User.js";
import { evaluateCompliance } from "../lib/clinicianCompliance.js";
import { complianceRole, isOwnStaff } from "../lib/complianceAccess.js";

/** The active clinicians this user may see, narrowed by the query, each with their compliance. */
async function complianceRows(req: Request) {
  const user = (req as any).user;
  const { opsManager, clinicianType, search } = req.query as Record<string, string | undefined>;
  const [clinicians, docs, users] = await Promise.all([
    (Clinician as any).find({}).lean(), (ClinicianComplianceDoc as any).find({}).lean(), (User as any).find({}).lean(),
  ]);
  const docsOf = new Map<string, any[]>();
  for (const doc of docs) {
    const own = docsOf.get(doc.clinician);
    if (own) own.push(doc); else docsOf.set(doc.clinician, [doc]);
  }
  const names = new Map<string, string>(users.map((u: any) => [String(u._id), u.fullName || u.name || ""]));
  const now = Date.now();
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
      ...evaluateCompliance(docsOf.get(String(c._id)) ?? [], now),
    }));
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
    const required = sum("required");
    const compliant = rows.filter((r: any) => r.shortfalls.length === 0);
    const notCompliant = rows.filter((r: any) => r.shortfalls.length > 0);
    res.json({
      overallPercentage: required ? Math.round((sum("valid") / required) * 100) : 0,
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
