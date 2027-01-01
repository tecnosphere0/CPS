/**
 * lib/clinicianCompliance.ts: which documents a clinician needs, the state of each, and what follows from
 * it: the percentage (CMP 05) and the pre-start checklist (CMP 06). Every screen, report and booking check
 * uses these functions, so they all give the same answer.
 */
import { query } from "../config/db.js";
import Clinician from "../models/Clinician.js";
import ClinicianComplianceDoc from "../models/ClinicianComplianceDoc.js";
import ComplianceCertificate from "../models/ComplianceCertificate.js";
import ComplianceDocument from "../models/ComplianceDocument.js";
import { COMPLIANCE_REMINDER_DAYS, CURRENT_CLINICIAN_STATUSES } from "../config/clinicianConfig.js";
import { CATALOGUE_CLINICIAN_TYPES } from "../config/complianceCatalogue.js";

const DAY_MS = 86_400_000;
const UK_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" });

/** The calendar day in the UK as "YYYY-MM-DD", whatever the time zone of the server. */
export const ukDay = (at: number = Date.now()): string => UK_DAY.format(at);

/** The hour in the UK, 0 to 23. */
export const ukHour = (at: number = Date.now()): number =>
  Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", hourCycle: "h23" }).format(at));

const word = (value: any): string => String(value ?? "").trim().toLowerCase();
const idOf = (record: any): string => String(record?._id ?? record?.id ?? "");

/** Active or onboarding, and not a leaver: someone whose end date has passed (section 10 pt13). */
export const isCurrentClinician = (clinician: any, today: string = ukDay()): boolean =>
  clinician.isActive !== false && CURRENT_CLINICIAN_STATUSES.includes(clinician.status ?? "active")
  && !(clinician.endDate && String(clinician.endDate).slice(0, 10) < today);

/* ── One document or certificate ─────────────────────────────────────────── */

/** A document is valid up to and including its expiry date. */
export const isPastExpiry = (record: any, today: string = ukDay()): boolean =>
  Boolean(record?.expiryDate) && String(record.expiryDate).slice(0, 10) < today;

/** The status today: an approved record is expired from the day after its expiry date, also before the daily job has run. */
export const statusOn = (record: any, today: string = ukDay()): string =>
  record.status === "approved" && isPastExpiry(record, today) ? "expired" : record.status || "missing";

/** Whole days from today to an expiry date; negative once it has passed. */
export const daysUntil = (expiryDate: any, today: string = ukDay()): number =>
  Math.round((Date.parse(String(expiryDate).slice(0, 10)) - Date.parse(today)) / DAY_MS);

const isValid = (record: any, today: string): boolean => statusOn(record, today) === "approved";

/** Approved, and the first reminder of its catalogue entry has been reached (CMP 02, CMP 07). */
export function isExpiring(record: any, entry: any, today: string = ukDay()): boolean {
  if (!record?.expiryDate || !isValid(record, today)) return false;
  return daysUntil(record.expiryDate, today) <= Math.max(0, ...(entry?.reminderDays ?? COMPLIANCE_REMINDER_DAYS.document));
}

/** The latest upload, or null. */
const latestOf = (records: any[]): any | null =>
  records.reduce((best, r) => {
    const time = (x: any) => String(x.uploadedAt || x.createdAt || "");
    return !best || time(r) >= time(best) ? r : best;
  }, null);

/**
 * Of several uploads of one document, the one that counts: the valid one that lasts longest or, when none is
 * valid, the latest. So a renewal that waits for review does not take away a document that is still valid.
 *
 * An entry imported with no file on record counts until a file was approved in its place (section 10 pt16).
 */
function currentOf(records: any[], today: string): any | null {
  const lasts = (r: any) => r.expiryDate || "9999-12-31";
  const hasFile = records.some((r) => !r.noFileOnRecord && ["approved", "expired"].includes(r.status));
  const counting = hasFile ? records.filter((r) => !r.noFileOnRecord) : records;
  const valid = counting.filter((r) => isValid(r, today));
  return valid.length ? valid.reduce((a, b) => (lasts(b) > lasts(a) ? b : a)) : latestOf(counting);
}

/* ── The catalogue and a clinician's documents ───────────────────────────── */

/** The active catalogue, in the order of the screens. */
export const activeCatalogue = (): Promise<any[]> =>
  (ComplianceDocument as any).find({ active: true }).sort({ displayOrder: 1, name: 1 }).lean();

/** The documents this clinician type must hold. While a clinician's type is not known, those that any type must hold. */
export function requiredDocuments(catalogue: any[], clinicianType: any): any[] {
  const type = word(clinicianType);
  const known = (CATALOGUE_CLINICIAN_TYPES as readonly string[]).includes(type);
  return catalogue.filter((entry) => entry.active !== false && (known ? entry.requiredFor.includes(type) : entry.requiredFor.length > 0));
}

/** Whether a clinician's document is for this catalogue entry: by its link or, without one, by its name. */
export const isFor = (doc: any, entry: any): boolean =>
  doc.catalogueId ? String(doc.catalogueId) === idOf(entry) : [entry.name, ...(entry.aliases ?? [])].some((name) => word(name) === word(doc.docName));

export interface DocumentState {
  /** The document that counts, or null when there is none. */
  current: any | null;
  status: string;
  expiring: boolean;
  /** A later upload than the one that counts: a renewal that waits for review or was rejected. */
  renewal: any | null;
}

export function documentState(entry: any, docs: any[], today: string = ukDay()): DocumentState {
  const own = docs.filter((doc) => isFor(doc, entry));
  const current = currentOf(own, today);
  const latest = latestOf(own);
  return {
    current,
    status: current ? statusOn(current, today) : "missing",
    expiring: isExpiring(current, entry, today),
    renewal: latest !== current && ["uploaded", "rejected"].includes(latest?.status) ? latest : null,
  };
}

/**
 * The reminders a clinician sees on their home page (CMP 10): the documents they are emailed about (CMP 07), from the
 * first reminder until the renewal is uploaded, soonest expiry first.
 */
export function remindersOf(catalogue: any[], docs: any[], today: string = ukDay()): Array<{ document: string; expiryDate: string; daysLeft: number }> {
  return catalogue
    .map((entry) => ({ entry, ...documentState(entry, docs, today) }))
    .filter(({ status, expiring, current, renewal }) => (status === "expired" || expiring) && current.expiryDate && renewal?.status !== "uploaded")
    .map(({ entry, current }) => ({ document: entry.name, expiryDate: current.expiryDate, daysLeft: daysUntil(current.expiryDate, today) }))
    .sort((a, b) => a.daysLeft - b.daysLeft);
}

/* ── Percentage (CMP 05) ─────────────────────────────────────────────────── */

export interface ComplianceResult {
  percentage: number;
  required: number;
  valid: number;
  /** Each required document that does not count, with the state it is in. */
  shortfalls: Array<{ document: string; status: string; expiryDate: string | null }>;
  /** All required documents count, and there is at least one. */
  complete: boolean;
}

/** Rounded, but 100 only when nothing is missing. With nothing required nothing was checked: that is 0, not 100. */
export const percentageOf = (valid: number, required: number): number =>
  required <= 0 ? 0 : valid >= required ? 100 : Math.min(99, Math.round((valid / required) * 100));

/** Section 10 pt5: approved, valid required documents divided by all required documents for the clinician's type. */
export function evaluateCompliance(clinicianType: any, docs: any[], catalogue: any[], now = Date.now()): ComplianceResult {
  const today = ukDay(now);
  const required = requiredDocuments(catalogue, clinicianType);
  const shortfalls: ComplianceResult["shortfalls"] = [];
  for (const entry of required) {
    const { current, status } = documentState(entry, docs, today);
    if (status !== "approved") shortfalls.push({ document: entry.name, status, expiryDate: current?.expiryDate ?? null });
  }
  const valid = required.length - shortfalls.length;
  return { percentage: percentageOf(valid, required.length), required: required.length, valid, shortfalls, complete: required.length > 0 && !shortfalls.length };
}

/** All documents, by clinician. */
export async function documentsByClinician(): Promise<Map<string, any[]>> {
  const byClinician = new Map<string, any[]>();
  for (const doc of await (ClinicianComplianceDoc as any).find({}).lean()) {
    const own = byClinician.get(doc.clinician);
    if (own) own.push(doc); else byClinician.set(doc.clinician, [doc]);
  }
  return byClinician;
}

export async function complianceOf(clinician: any, now = Date.now()): Promise<ComplianceResult> {
  const [docs, catalogue] = await Promise.all([
    (ClinicianComplianceDoc as any).find({ clinician: idOf(clinician) }).lean(), activeCatalogue(),
  ]);
  return evaluateCompliance(clinician.clinicianType, docs, catalogue, now);
}

export async function computeCompliancePercentage(clinicianId: string, now = Date.now()): Promise<number> {
  const clinician = await (Clinician as any).findById(clinicianId).lean();
  return (await complianceOf(clinician ?? { _id: clinicianId }, now)).percentage;
}

/** Stores the percentage on the clinician (Appendix A section 08) after a change to their documents. Returns it. */
export async function recalcCompliancePercentage(clinicianId: string, now = Date.now()): Promise<number> {
  const percentage = await computeCompliancePercentage(clinicianId, now);
  await (Clinician as any).findByIdAndUpdate(clinicianId, { compliancePercentage: percentage });
  return percentage;
}

/** The same for every clinician, after a change to the catalogue. */
export async function recalcAllCompliancePercentages(now = Date.now()): Promise<number> {
  const [clinicians, docsOf, catalogue] = await Promise.all([(Clinician as any).find({}).lean(), documentsByClinician(), activeCatalogue()]);
  let changed = 0;
  for (const c of clinicians) {
    const { percentage } = evaluateCompliance(c.clinicianType, docsOf.get(idOf(c)) ?? [], catalogue, now);
    if (percentage === Number(c.compliancePercentage)) continue;
    await (Clinician as any).findByIdAndUpdate(idOf(c), { compliancePercentage: percentage });
    changed++;
  }
  return changed;
}

/* ── Certificates (CMP 04) ───────────────────────────────────────────────── */

/**
 * The status and expiry date that a document has from its certificates: valid only if all are valid, and it
 * expires with the earliest that was approved. A certificate that is uploaded again under the same name replaces
 * the earlier one once it is approved.
 */
export function fromCertificates(certificates: any[], today: string = ukDay()): { status: string; expiryDate: string | null; noFileOnRecord: boolean } {
  const byName = new Map<string, any[]>();
  for (const c of certificates) byName.set(word(c.name), [...(byName.get(word(c.name)) ?? []), c]);
  const current = [...byName.values()].map((versions) => currentOf(versions, today));
  const statuses = current.map((c) => statusOn(c, today));
  return {
    status: ["expired", "rejected", "missing", "uploaded"].find((s) => statuses.includes(s)) ?? "approved",
    // The date of an upload that waits for review, or was rejected, is not a date that anything expires on.
    expiryDate: current.filter((c, i) => ["approved", "expired"].includes(statuses[i])).map((c) => c.expiryDate).filter(Boolean).sort()[0] ?? null,
    noFileOnRecord: current.length > 0 && current.every((c) => c.noFileOnRecord),
  };
}

/** Writes that status and date on the document after a change to its certificates. Returns the document. */
export async function syncFromCertificates(documentId: string, today: string = ukDay()): Promise<any> {
  const [doc, certificates] = await Promise.all([
    (ClinicianComplianceDoc as any).findById(documentId).lean(), (ComplianceCertificate as any).find({ document: documentId }).lean(),
  ]);
  if (!doc) return null;
  // Without certificates the document is what its own file is; one that never had a file is missing again.
  const change = certificates.length ? fromCertificates(certificates, today)
    : doc.fileUrl || doc.noFileOnRecord ? {} : { status: "missing", expiryDate: null };
  return (ClinicianComplianceDoc as any).findByIdAndUpdate(documentId, change, { new: true });
}

/* ── Expiry ──────────────────────────────────────────────────────────────── */

/**
 * Marks the approved documents and certificates whose expiry date has passed as expired. An upload that waits for
 * review stays in the review queue: nobody approved it, so it cannot expire. Returns the documents that changed,
 * each with the status it had.
 */
export async function markExpiredComplianceDocs(now = Date.now()): Promise<any[]> {
  const today = ukDay(now);
  const due = (table: string, columns: string) =>
    query(`SELECT ${columns} FROM ${table} WHERE status = 'approved' AND expiry_date < $1::date`, [today]).then((r) => r.rows);

  const affected: any[] = [];
  for (const { id } of await due("clinician_compliance_docs", "id")) {
    const doc = await (ClinicianComplianceDoc as any).findById(id).lean();
    await (ClinicianComplianceDoc as any).findByIdAndUpdate(id, { status: "expired" });
    affected.push({ ...doc, status: "expired", previousStatus: doc.status });
  }
  const parents = new Set<string>();
  for (const { id, document_id } of await due("compliance_certificates", "id, document_id")) {
    await (ComplianceCertificate as any).findByIdAndUpdate(id, { status: "expired" });
    parents.add(document_id);
  }
  for (const id of parents) {
    const before = await (ClinicianComplianceDoc as any).findById(id).lean();
    const after = await syncFromCertificates(id, today);
    if (after.status === "expired" && before.status !== "expired") affected.push({ ...before, status: "expired", previousStatus: before.status });
  }
  return affected;
}

/* ── Pre-start checklist (CMP 06) ────────────────────────────────────────── */

export interface PreStartResult { complete: boolean; required: string[]; missing: string[]; startDate: any }

/**
 * The documents marked pre-start required for the clinician's type; complete when all are approved and valid. With
 * none marked nothing was checked, so that is not complete. Module 05 confirms a booking only when it is complete.
 */
export async function preStartComplete(clinicianId: string, now = Date.now()): Promise<PreStartResult> {
  // A shift can hold the id of the user account; the documents belong to the clinician record.
  const clinician = (await (Clinician as any).findById(clinicianId).lean()) ?? (await (Clinician as any).findOne({ user: clinicianId }).lean());
  const [catalogue, docs] = await Promise.all([
    activeCatalogue(), (ClinicianComplianceDoc as any).find({ clinician: clinician ? idOf(clinician) : clinicianId }).lean(),
  ]);
  const required = requiredDocuments(catalogue, clinician?.clinicianType).filter((entry) => entry.preStartRequired);
  const missing = required.filter((entry) => documentState(entry, docs, ukDay(now)).status !== "approved");
  return {
    complete: required.length > 0 && missing.length === 0,
    required: required.map((entry) => entry.name),
    missing: missing.map((entry) => entry.name),
    startDate: clinician?.startDate ?? null,
  };
}
