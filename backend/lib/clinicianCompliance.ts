/**
 * lib/clinicianCompliance.ts — CLN 04 compliance-% + expiry logic.
 *
 * The live compliance % is recomputed on every upload / approve / reject / expiry /
 * removal. Formula + "expired counts as missing" + "empty = full" are FLAGGED defaults in
 * config/clinicianConfig.ts (§10 pt4). Reads/writes the JSON app_records layer only.
 */
import Clinician from "../models/Clinician.js";
import ClinicianComplianceDoc from "../models/ClinicianComplianceDoc.js";
import ComplianceDocument from "../models/ComplianceDocument.js";
import { idsOfClinician } from "./clinicianRestriction.js";
import {
  COMPLIANCE_EXPIRED_COUNTS_AS_MISSING,
  COMPLIANCE_EMPTY_IS_FULL,
  COMPLIANCE_REMINDER_DAYS,
  COMPLIANCE_DOC_TYPES,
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

/** Normalize a doc type / name / key for matching against the required set. */
function normType(s: any): string {
  return String(s ?? "").trim().toLowerCase();
}

/**
 * §10 pt4 (review #2/#3) — % is computed against the REQUIRED doc-type set
 * (COMPLIANCE_DOC_TYPES, a provisional required set pending CPS confirmation of the
 * per-type requirements), NOT merely the rows that happen to exist. Each required type
 * is compliant ONLY if a matching doc is present AND approved AND not expired. A required
 * type that is missing, rejected, or expired is NON-compliant and stays in the denominator,
 * so a single approved doc can never read as 100%. (The old "status !== 'rejected'" exclusion
 * and the "existing rows = denominator" behaviour are removed.)
 */
export async function computeCompliancePercentage(clinicianId: string, now = Date.now()): Promise<number> {
  const docs: any[] = await (ClinicianComplianceDoc as any).find({ clinician: clinicianId }).lean();

  const required = COMPLIANCE_DOC_TYPES as readonly string[];
  const total = required.length;
  if (total === 0) return COMPLIANCE_EMPTY_IS_FULL ? 100 : 0;

  // Index existing docs by normalized type, preferring an approved+valid match per type.
  const byType = new Map<string, any[]>();
  for (const d of docs || []) {
    for (const key of [normType(d.docName), normType(d.docKey)]) {
      if (!key) continue;
      const arr = byType.get(key) || [];
      arr.push(d);
      byType.set(key, arr);
    }
  }

  // Review (F2 dedup) — one PHYSICAL document must not satisfy two required types. Track the
  // doc ids already credited so, e.g., a single file whose docName matches one type and docKey
  // another is counted once, not twice.
  const usedDocIds = new Set<string>();
  const docId = (d: any) => String(d?._id ?? d?.id ?? "");
  let satisfied = 0;
  for (const type of required) {
    const matches = byType.get(normType(type)) || [];
    // A required type is satisfied iff some matching doc is effectively approved (approved +
    // not expired) AND has not already been credited to another required type.
    const match = matches.find((d) => isEffectivelyApproved(d, now) && !usedDocIds.has(docId(d)));
    if (match) {
      usedDocIds.add(docId(match));
      satisfied++;
    }
  }
  return Math.round((satisfied / total) * 100);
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

/**
 * Pre-start checklist (Module 05 ROT 06, Module 06 §10 pt3): the active documents that the catalogue marks
 * `preStartRequired` for this clinician. Each needs an approved document of the clinician that has not expired.
 *
 * The catalogue says who a document is for in `applicableTo`: "Clinician", "All", or a clinician type.
 * With an empty list nothing was checked, so that is not complete: no booking can be confirmed until the catalogue
 * marks at least one document for this clinician (Module 06 marks its 10).
 */
export async function preStartComplete(
  clinicianId: string, now = Date.now()
): Promise<{ complete: boolean; required: string[]; missing: string[]; startDate: any }> {
  // A shift can hold the id of the user account; the documents belong to the clinician record.
  const ids = await idsOfClinician(String(clinicianId));
  const clinicians: any[] = (await Promise.all(ids.map((id) => (Clinician as any).findById(id).lean()))).filter(Boolean);
  const docs: any[] = (await Promise.all(ids.map((id) => (ClinicianComplianceDoc as any).find({ clinician: id }).lean()))).flat();

  const audience = new Set(["", "clinician", "all", ...clinicians.map((c) => normType(c.clinicianType))]);
  const catalogue: any[] = await (ComplianceDocument as any).find({ active: true }).sort({ displayOrder: 1, name: 1 }).lean();
  const required = catalogue.filter((d) => d.preStartRequired === true
    && (Array.isArray(d.applicableTo) && d.applicableTo.length ? d.applicableTo : [d.applicableTo]).some((a: any) => audience.has(normType(a))));

  // A clinician's document is for the catalogue document in its key or, without one, the one it is named after.
  const names = new Map(catalogue.map((d) => [normType(d.name), String(d._id)]));
  const known = new Set(names.values());
  const approved = new Set(docs.filter((d) => isEffectivelyApproved(d, now)).map((d) =>
    known.has(String(d.docKey)) ? String(d.docKey) : names.get(normType(d.docName)) ?? names.get(normType(d.docKey))));
  const missing = required.filter((d) => !approved.has(String(d._id))).map((d) => d.name);
  return { complete: required.length > 0 && missing.length === 0, required: required.map((d) => d.name), missing, startDate: clinicians[0]?.startDate ?? null };
}
