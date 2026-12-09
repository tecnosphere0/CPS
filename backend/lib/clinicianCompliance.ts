/**
 * lib/clinicianCompliance.ts — CLN 04 compliance-% + expiry logic.
 *
 * The live compliance % is recomputed on every upload / approve / reject / expiry /
 * removal. Formula + "expired counts as missing" + "empty = full" are FLAGGED defaults in
 * config/clinicianConfig.ts (§10 pt4). Reads/writes the JSON app_records layer only.
 */
import Clinician from "../models/Clinician.js";
import ClinicianComplianceDoc from "../models/ClinicianComplianceDoc.js";
import {
  COMPLIANCE_EXPIRED_COUNTS_AS_MISSING,
  COMPLIANCE_EMPTY_IS_FULL,
  COMPLIANCE_REMINDER_DAYS,
} from "../config/clinicianConfig.js";

const DAY_MS = 86_400_000;

function isExpired(doc: any, now: number): boolean {
  if (!doc?.expiryDate) return false;
  const t = new Date(doc.expiryDate).getTime();
  return !Number.isNaN(t) && t < now;
}

/** A doc counts toward compliance only if approved AND not past expiry (per the flag). */
function isEffectivelyApproved(doc: any, now: number): boolean {
  if (doc?.status !== "approved") return false;
  if (COMPLIANCE_EXPIRED_COUNTS_AS_MISSING && isExpired(doc, now)) return false;
  return true;
}

/** §10 pt4 — % = approved mandatory / total mandatory (expired = missing; empty = full). */
export async function computeCompliancePercentage(clinicianId: string, now = Date.now()): Promise<number> {
  const docs: any[] = await (ClinicianComplianceDoc as any).find({ clinician: clinicianId }).lean();
  const mandatory = (docs || []).filter((d) => d.mandatory !== false && d.status !== "rejected");
  const total = mandatory.length;
  if (total === 0) return COMPLIANCE_EMPTY_IS_FULL ? 100 : 0;
  const approved = mandatory.filter((d) => isEffectivelyApproved(d, now)).length;
  return Math.round((approved / total) * 100);
}

/** Recompute and persist the clinician's compliancePercentage. Returns the new value. */
export async function recalcCompliancePercentage(clinicianId: string, now = Date.now()): Promise<number> {
  const pct = await computeCompliancePercentage(clinicianId, now);
  try {
    await (Clinician as any).findByIdAndUpdate(String(clinicianId), { compliancePercentage: pct });
  } catch {
    /* best-effort: the % is also computable read-time */
  }
  return pct;
}

/**
 * Mark approved/uploaded docs whose expiry has passed as "expired".
 * Returns the affected docs (with clinician ids) so callers can recalc + alert.
 */
export async function markExpiredComplianceDocs(now = Date.now()): Promise<any[]> {
  const docs: any[] = await (ClinicianComplianceDoc as any).find({}).lean();
  const affected: any[] = [];
  for (const d of docs || []) {
    if ((d.status === "approved" || d.status === "uploaded") && isExpired(d, now)) {
      await (ClinicianComplianceDoc as any).findByIdAndUpdate(String(d._id ?? d.id), { status: "expired" });
      affected.push({ ...d, status: "expired" });
    }
  }
  return affected;
}

/**
 * Docs due a reminder now: those whose whole-days-until-expiry equals one of the agreed
 * reminder points (§10 pt1 flagged schedule). Does not send — returns the list to alert.
 */
export async function complianceReminders(now = Date.now()): Promise<Array<{ doc: any; daysUntil: number }>> {
  const points = new Set<number>(COMPLIANCE_REMINDER_DAYS as readonly number[]);
  const docs: any[] = await (ClinicianComplianceDoc as any).find({}).lean();
  const out: Array<{ doc: any; daysUntil: number }> = [];
  for (const d of docs || []) {
    if (!d.expiryDate || d.status === "rejected") continue;
    const t = new Date(d.expiryDate).getTime();
    if (Number.isNaN(t)) continue;
    const daysUntil = Math.ceil((t - now) / DAY_MS);
    if (points.has(daysUntil)) out.push({ doc: d, daysUntil });
  }
  return out;
}

/** Pre-start checklist: are all mandatory docs approved (before the clinician's start date)? */
export async function preStartComplete(clinicianId: string, now = Date.now()): Promise<{ complete: boolean; missing: string[]; startDate: any }> {
  const clinician: any = await (Clinician as any).findById(String(clinicianId)).lean();
  const docs: any[] = await (ClinicianComplianceDoc as any).find({ clinician: clinicianId }).lean();
  const mandatory = (docs || []).filter((d) => d.mandatory !== false);
  const missing = mandatory.filter((d) => !isEffectivelyApproved(d, now)).map((d) => d.docName || d.docKey || "document");
  return { complete: mandatory.length > 0 && missing.length === 0, missing, startDate: clinician?.startDate ?? null };
}
