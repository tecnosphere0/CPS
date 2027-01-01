/**
 * lib/trainingAccess.ts: who may see and do what in training and supervision (Module 07 section 4, section 10 pt12).
 *
 *   super_admin          everything; the only role that deletes (section 10 pt17)
 *   compliance_training  the whole module, except deleting
 *   director             read only: sessions with their notes, forms and documents, competencies, the missed log, CPPE,
 *                        MHRA percentages
 *   ops_manager          their own staff (clinician.opsLead), read only: RAG, missed log, CPPE status
 *   workforce            all clinicians: RAG, which they may change with a reason, and CPPE status
 *   clinician            their own: sessions with notes and documents, reflection, MHRA alerts, CPPE, self-assessment
 *   finance, any other   nothing
 *
 * The resources library is for every role named here except finance (TRN 07).
 * A route names the roles; this file decides whose record it may be and which fields go out.
 */
import { Request } from "express";
import Clinician from "../models/Clinician.js";
import { verifyToken } from "../middleware/auth.js";
import { allowRoles } from "../middleware/roleCheck.js";
import { logAudit, getCleanPath } from "../middleware/auditLogger.js";
import { assertClinicianAccess } from "./clinicianAccess.js";
import { complianceRole as roleOf, isOwnStaff, userIdOf } from "./complianceAccess.js";
import { refusal } from "./trainingStore.js";

export { roleOf, userIdOf };

export const MANAGERS = ["super_admin", "compliance_training"];
/** Notes, forms and documents: they can hold clinical cases (TRN 12). */
export const CONTENT_ROLES = [...MANAGERS, "director"];
export const MISSED_LOG_ROLES = [...CONTENT_ROLES, "ops_manager"];
/** The RAG status and the CPPE status of clinicians. */
export const STATUS_ROLES = [...MISSED_LOG_ROLES, "workforce"];
export const RAG_CHANGE_ROLES = [...MANAGERS, "workforce"];
export const LIBRARY_ROLES = [...STATUS_ROLES, "clinician"];

export const only = (...roles: string[]) => [verifyToken, allowRoles(...roles)];
/** Notes and documents are also for the clinician they are about; whose record it is, is checked with the record. */
export const maySeeContent = (user: any): boolean => [...CONTENT_ROLES, "clinician"].includes(roleOf(user));

/** The clinician, if this user may see their training data. Throws 403 (with an audit entry) or 404. */
export async function clinicianFor(req: Request, clinicianId: string): Promise<any> {
  const user = (req as any).user;
  if (roleOf(user) === "clinician") await assertClinicianAccess(req as any, clinicianId); // own record only; logs an attempt on another
  const clinician = await (Clinician as any).findById(clinicianId).lean();
  if (!clinician) throw refusal(404, "Clinician not found");
  if (roleOf(user) === "ops_manager" && !isOwnStaff(clinician, user)) {
    await logAudit(req as any, "ACCESS_DENIED", "Training", {
      resourceId: clinicianId,
      clinician_id: clinicianId,
      detail: `Access denied to ${req.method} ${getCleanPath(req)}: not one of your staff`,
      status: "forbidden",
      before: { role: user?.role },
    });
    throw refusal(403, "Access denied: not one of your staff");
  }
  return clinician;
}

/** The fields of `all` that are named, in that order. */
export const pick = (all: any, fields: readonly string[]): any =>
  Object.fromEntries(fields.filter((field) => field in all).map((field) => [field, all[field]]));

const CPPE_STATUS = ["clinicianId", "clinicianName", "enrolled", "exempt", "completed", "startDate", "maxDays", "courseMonths", "enrolledAt", "completedAt", "progressPct", "modules",
  "status", "courseEndsOn", "monthsRemaining", "courseEnded", "daysUsedBefore", "daysKnown", "daysUsed", "daysBooked", "daysLeft", "daysBeforeMissing", "partDays",
  "daysExpected", "progress", "overLimit", "behindSince", "noDatesSince"];
const CPPE_DETAILS = ["exemptReason", "notes"];

/** A CPPE record as this user may see it: an ops_manager and workforce see the status, not the notes or the reason. */
export const cppeView = (record: any, user: any): any =>
  pick(record, maySeeContent(user) ? [...CPPE_STATUS, ...CPPE_DETAILS] : CPPE_STATUS);

/** A clinician record without their CPPE, which goes out through the training API only. */
export function withoutCppe(clinician: any): any {
  if (!clinician) return clinician;
  const { cppeStatus, ...rest } = JSON.parse(JSON.stringify(clinician));
  return rest;
}
