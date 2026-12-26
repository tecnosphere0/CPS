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

export interface ComplianceResult {
  percentage: number;
  required: number;
  valid: number;
  /** Each required document that does not count, with the state it is in. */
  shortfalls: Array<{ document: string; status: string; expiryDate: string | null }>;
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
export function evaluateCompliance(docs: any[], now = Date.now()): ComplianceResult {
  const required = COMPLIANCE_DOC_TYPES as readonly string[];
  if (required.length === 0) return { percentage: COMPLIANCE_EMPTY_IS_FULL ? 100 : 0, required: 0, valid: 0, shortfalls: [] };

  // Index existing docs by normalized type.
  const byType = new Map<string, any[]>();
  for (const d of docs || []) {
    for (const key of [normType(d.docName), normType(d.docKey)]) {
      if (key) byType.set(key, [...(byType.get(key) || []), d]);
    }
  }

  // Review (F2 dedup) — one PHYSICAL document must not satisfy two required types. Track the
  // doc ids already credited so, e.g., a single file whose docName matches one type and docKey
  // another is counted once, not twice.
  const usedDocIds = new Set<string>();
  const docId = (d: any) => String(d?._id ?? d?.id ?? "");
  const shortfalls: ComplianceResult["shortfalls"] = [];
  for (const type of required) {
    const matches = (byType.get(normType(type)) || []).filter((d) => !usedDocIds.has(docId(d)));
    // A required type is satisfied iff some matching doc is effectively approved (approved +
    // not expired) AND has not already been credited to another required type.
    const match = matches.find((d) => isEffectivelyApproved(d, now));
    if (match) {
      usedDocIds.add(docId(match));
      continue;
    }
    // What there is instead: the latest one, or nothing.
    const latest = matches.reduce((a, d) => (!a || String(d.uploadedAt ?? "") >= String(a.uploadedAt ?? "") ? d : a), null);
    shortfalls.push({
      document: type,
      status: !latest ? "missing" : latest.status === "approved" ? "expired" : latest.status,
      expiryDate: latest?.expiryDate ?? null,
    });
  }
  const valid = required.length - shortfalls.length;
  return { percentage: Math.round((valid / required.length) * 100), required: required.length, valid, shortfalls };
}

export async function computeCompliancePercentage(clinicianId: string, now = Date.now()): Promise<number> {
  return evaluateCompliance(await (ClinicianComplianceDoc as any).find({ clinician: clinicianId }).lean(), now).percentage;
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
 * Returns the affected docs (with clinician ids and the status each had) so callers can recalc + alert.
 */
export async function markExpiredComplianceDocs(now = Date.now()): Promise<any[]> {
  const docs: any[] = await (ClinicianComplianceDoc as any).find({}).lean();
  const affected: any[] = [];
  for (const d of docs || []) {
    if ((d.status === "approved" || d.status === "uploaded") && isExpired(d, now)) {
      await (ClinicianComplianceDoc as any).findByIdAndUpdate(String(d._id ?? d.id), { status: "expired" });
      affected.push({ ...d, status: "expired", previousStatus: d.status });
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
