/**
 * lib/complianceAccess.ts: who may see and do what with compliance data (Module 06 section 4,
 * section 10 pt9). Every compliance route and every compliance response goes through this file.
 *
 *   super_admin          everything; the only role that deletes
 *   compliance_training  all clinicians: review, upload, bulk upload, catalogue, report, files
 *   ops_manager          their own staff (clinician.opsLead): status, expiry date, percentage; no files
 *   workforce, director  all clinicians: status, expiry date, percentage; no files
 *   clinician            their own record: status, expiry, rejection reason, percentage, upload, own files
 *   finance, any other   nothing
 */
import { Request, Response, NextFunction } from "express";
import Clinician from "../models/Clinician.js";
import { assertClinicianAccess } from "./clinicianAccess.js";
import { normalizeRole } from "../middleware/roleCheck.js";
import { logAudit, getCleanPath } from "../middleware/auditLogger.js";

export const COMPLIANCE_MANAGERS = ["super_admin", "compliance_training"];
export const COMPLIANCE_STAFF = [...COMPLIANCE_MANAGERS, "ops_manager", "workforce", "director"];
/** One clinician's record: the staff roles, and the clinician for their own. */
export const COMPLIANCE_RECORD_ROLES = [...COMPLIANCE_STAFF, "clinician"];
/** Upload and open files: the managers, and the clinician for their own. */
export const COMPLIANCE_FILE_ROLES = [...COMPLIANCE_MANAGERS, "clinician"];

/** The role key as section 4 names it ("training" is the older key of compliance_training). */
export const complianceRole = (user: any): string => normalizeRole(user?.role)[0] ?? "";
export const isComplianceManager = (user: any): boolean => COMPLIANCE_MANAGERS.includes(complianceRole(user));
export const userIdOf = (user: any): string => String(user?._id ?? user?.id ?? "");

export const isOwnStaff = (clinician: any, user: any): boolean => {
  const lead = String(clinician?.opsLead?._id ?? clinician?.opsLead ?? "");
  return lead !== "" && lead === userIdOf(user);
};

/** Whether a clinician record goes to this user with its compliance. The routes give a clinician only their own record. */
export const maySeeCompliance = (clinician: any, user: any): boolean => {
  const role = complianceRole(user);
  return COMPLIANCE_RECORD_ROLES.includes(role) && (role !== "ops_manager" || isOwnStaff(clinician, user));
};

const refusal = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

async function refuse(req: Request, clinicianId: string, why: string): Promise<never> {
  await logAudit(req as any, "ACCESS_DENIED", "Compliance", {
    resourceId: clinicianId,
    clinician_id: clinicianId,
    detail: `Access denied to ${req.method} ${getCleanPath(req)}: ${why}`,
    status: "forbidden",
    before: { role: (req as any).user?.role },
  });
  throw refusal(403, `Access denied: ${why}`);
}

/** The clinician, if this user may see their compliance (with `file`: may open their files). Throws 403 or 404. */
export async function complianceClinician(req: Request, clinicianId: string, { file = false } = {}): Promise<any> {
  const user = (req as any).user;
  const role = complianceRole(user);
  if (!(file ? COMPLIANCE_FILE_ROLES : COMPLIANCE_RECORD_ROLES).includes(role)) {
    await refuse(req, clinicianId, file ? "this role cannot open compliance files" : "this role has no access to compliance");
  }
  if (role === "clinician") await assertClinicianAccess(req as any, clinicianId); // own record only; logs an attempt on another

  const clinician = await (Clinician as any).findById(clinicianId).lean();
  if (!clinician) throw refusal(404, "Clinician not found");
  if (role === "ops_manager" && !isOwnStaff(clinician, user)) await refuse(req, clinicianId, "not one of your staff");
  return clinician;
}

/** Route guard for /clinicians/:id. The clinician is left on `res.locals.clinician`. */
export async function requireComplianceRecord(req: Request, res: Response, next: NextFunction) {
  try {
    res.locals.clinician = await complianceClinician(req, String(req.params.id));
    return next();
  } catch (err: any) {
    if (err.statusCode && err.statusCode < 500) return res.status(err.statusCode).json({ message: err.message });
    return next(err);
  }
}

const OPEN_TO_ALL = ["_id", "clinician", "document", "catalogueId", "docName", "docKey", "name", "mandatory", "status", "expiring", "expiryDate"];
const CLINICIAN_ALSO = ["fileName", "noFileOnRecord", "uploadedAt", "approvedAt", "rejectedAt", "rejectReason"];
const NEVER_SENT = ["fileUrl", "storagePath", "bucket"];

/** Whether this user may know of a catalogue entry: a clinician does not see those that are not shown to clinicians. */
export const maySeeEntry = (entry: any, user: any): boolean => complianceRole(user) !== "clinician" || entry?.visibleToClinician !== false;

/** Why this user may not upload or change a document of this entry, or null when they may (CMP 01). */
export const uploadRefusal = (entry: any, user: any): string | null =>
  complianceRole(user) === "clinician" && entry && (entry.clinicianCanUpload === false || entry.visibleToClinician === false)
    ? "Compliance and Training uploads this document for you" : null;

/**
 * A document or certificate as this user may see it. The stored location is never sent to anyone: a
 * file is opened through a link from lib/complianceFiles.ts, and `hasFile` says whether there is one.
 */
export function complianceView(record: any, user: any): any {
  if (!record) return record;
  const role = complianceRole(user);
  const all = JSON.parse(JSON.stringify(record));
  let fields = OPEN_TO_ALL;
  if (COMPLIANCE_MANAGERS.includes(role)) fields = Object.keys(all).filter((k) => !NEVER_SENT.includes(k));
  else if (role === "clinician") fields = [...OPEN_TO_ALL, ...CLINICIAN_ALSO];
  const view: any = {};
  for (const field of fields) if (field in all) view[field] = all[field];
  if (COMPLIANCE_FILE_ROLES.includes(role)) view.hasFile = Boolean(all.fileUrl);
  return view;
}
