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
import { COMPLIANCE_REMINDER_DAYS, COMPLIANCE_EXPIRING_DAYS } from "../config/clinicianConfig.js";
import { CATALOGUE_CLINICIAN_TYPES } from "../config/complianceCatalogue.js";

const DAY_MS = 86_400_000;
const UK_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" });

/** The calendar day in the UK as "YYYY-MM-DD", whatever the time zone of the server. */
export const ukDay = (at: number = Date.now()): string => UK_DAY.format(at);

const word = (value: any): string => String(value ?? "").trim().toLowerCase();
const idOf = (record: any): string => String(record?._id ?? record?.id ?? "");

/* ── One document or certificate ─────────────────────────────────────────── */

/** A document is valid up to and including its expiry date. */
export const isPastExpiry = (record: any, today: string = ukDay()): boolean =>
  Boolean(record?.expiryDate) && String(record.expiryDate).slice(0, 10) < today;

/** The status today: an approved record is expired from the day after its expiry date, also before the daily job has run. */
export const statusOn = (record: any, today: string = ukDay()): string =>
  record.status === "approved" && isPastExpiry(record, today) ? "expired" : record.status || "missing";

const isValid = (record: any, today: string): boolean => statusOn(record, today) === "approved";

/** Approved, and within the reminder period before its expiry date (CMP 02, CMP 07). */
export function isExpiring(record: any, category = "", today: string = ukDay()): boolean {
  if (!record?.expiryDate || !isValid(record, today)) return false;
  const daysLeft = (Date.parse(String(record.expiryDate).slice(0, 10)) - Date.parse(today)) / DAY_MS;
  return daysLeft <= (category === "training" ? COMPLIANCE_EXPIRING_DAYS.training : COMPLIANCE_EXPIRING_DAYS.document);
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
 */
function currentOf(records: any[], today: string): any | null {
  const lasts = (r: any) => r.expiryDate || "9999-12-31";
  const valid = records.filter((r) => isValid(r, today));
  return valid.length ? valid.reduce((a, b) => (lasts(b) > lasts(a) ? b : a)) : latestOf(records);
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
    expiring: isExpiring(current, entry.category, today),
    renewal: latest !== current && ["uploaded", "rejected"].includes(latest?.status) ? latest : null,
  };
}

/* ── Percentage (CMP 05) ─────────────────────────────────────────────────── */

export interface ComplianceResult {
  percentage: number;
  required: number;
  valid: number;
  /** Each required document that does not count, with the state it is in. */
  shortfalls: Array<{ document: string; status: string; expiryDate: string | null }>;
}

/** Rounded, but 100 only when nothing is missing. A clinician type that needs no documents is complete. */
export const percentageOf = (valid: number, required: number): number =>
  valid >= required ? 100 : Math.min(99, Math.round((valid / required) * 100));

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
  return { percentage: percentageOf(valid, required.length), required: required.length, valid, shortfalls };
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
 * expires with the earliest. A certificate that is uploaded again under the same name replaces the earlier one.
 */
export function fromCertificates(certificates: any[], today: string = ukDay()): { status: string; expiryDate: string | null } {
  const byName = new Map<string, any[]>();
  for (const c of certificates) byName.set(word(c.name), [...(byName.get(word(c.name)) ?? []), c]);
  const current = [...byName.values()].map((versions) => currentOf(versions, today));
  const statuses = current.map((c) => statusOn(c, today));
  return {
    status: ["expired", "rejected", "missing", "uploaded"].find((s) => statuses.includes(s)) ?? "approved",
    expiryDate: current.map((c) => c.expiryDate).filter(Boolean).sort()[0] ?? null,
  };
}

/** Writes that status and date on the document after a change to its certificates. Returns the document. */
export async function syncFromCertificates(documentId: string, today: string = ukDay()): Promise<any> {
  const [doc, certificates] = await Promise.all([
    (ClinicianComplianceDoc as any).findById(documentId).lean(), (ComplianceCertificate as any).find({ document: documentId }).lean(),
  ]);
  if (!doc) return null;
  // Without certificates the document is what its own file is; one that never had a file is missing again.
  const change = certificates.length ? { ...fromCertificates(certificates, today), noFileOnRecord: certificates.every((c: any) => c.noFileOnRecord) }
    : doc.fileUrl || doc.noFileOnRecord ? {} : { status: "missing", expiryDate: null };
  return (ClinicianComplianceDoc as any).findByIdAndUpdate(documentId, change, { new: true });
}

/* ── Expiry ──────────────────────────────────────────────────────────────── */

/**
 * Marks the approved and uploaded documents and certificates whose expiry date has passed as expired. Returns
 * the documents that changed, each with the status it had.
 */
export async function markExpiredComplianceDocs(now = Date.now()): Promise<any[]> {
  const today = ukDay(now);
  const due = (table: string, columns: string) =>
    query(`SELECT ${columns} FROM ${table} WHERE status IN ('approved', 'uploaded') AND expiry_date < $1::date`, [today]).then((r) => r.rows);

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

/**
 * Docs due a reminder now: those whose days until expiry equal one of the reminder points. Does not send.
 * The schedule and the emails of CMP 07 and CMP 08 replace this in Step 5.
 */
export async function complianceReminders(now = Date.now()): Promise<Array<{ doc: any; daysUntil: number }>> {
  const points = new Set<number>(COMPLIANCE_REMINDER_DAYS as readonly number[]);
  const today = Date.parse(ukDay(now));
  const docs: any[] = await (ClinicianComplianceDoc as any).find({}).lean();
  return docs
    .filter((d) => d.expiryDate && d.status !== "rejected")
    .map((doc) => ({ doc, daysUntil: Math.round((Date.parse(doc.expiryDate) - today) / DAY_MS) }))
    .filter(({ daysUntil }) => points.has(daysUntil));
}

/* ── Pre-start checklist (CMP 06) ────────────────────────────────────────── */

export interface PreStartResult { complete: boolean; required: string[]; missing: string[]; startDate: any }

/**
 * The documents marked pre-start required for the clinician's type; complete when all are approved and valid.
 * Module 05 confirms a booking only when it is complete.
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
    complete: missing.length === 0,
    required: required.map((entry) => entry.name),
    missing: missing.map((entry) => entry.name),
    startDate: clinician?.startDate ?? null,
  };
}
