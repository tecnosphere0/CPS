/**
 * lib/complianceBulk.ts: bulk upload by Compliance and Training (CMP 03, section 10 pt8).
 *
 * `planBulk` works out what each row would do: the preview shows it, and a save checks the same again.
 * `saveBulk` writes the rows as approved documents, all of them or none. A file belongs to the clinician and
 * the document type that were chosen for it; its name is never used to find either.
 */
import Clinician from "../models/Clinician.js";
import ClinicianComplianceDoc from "../models/ClinicianComplianceDoc.js";
import ComplianceCertificate from "../models/ComplianceCertificate.js";
import { COMPLIANCE_ALLOWED_FILE_TYPES, COMPLIANCE_MAX_FILE_MB } from "../config/clinicianConfig.js";
import { COMPLIANCE_MAX_FILE_BYTES, isComplianceFileName } from "../middleware/upload.js";
import { activeCatalogue, documentState, isPastExpiry, recalcCompliancePercentage, syncFromCertificates } from "./clinicianCompliance.js";
import { applyGphcExpiry, expiryDateFor } from "./complianceReview.js";

export interface BulkRow {
  clinicianId: string;
  catalogueId: string;
  /** Training is kept as certificates, each with a name (CMP 04). */
  certificateName?: string;
  expiryDate?: string | null;
  fileName: string;
  size?: number;
  /** Only when the browser sent the file straight to the object store. */
  fileUrl?: string;
}

export interface PlannedRow {
  row: number;
  /** Why the row cannot be saved, or null when it can. */
  problem: string | null;
  /** What to know before saving it. */
  notes: string[];
  clinicianName: string;
  document: string;
  certificateName: string;
  expiryDate: string | null;
  fileName: string;
  status: "approved" | "expired";
}

/** A planned row with the records it is about; these stay on the server. */
interface Plan { view: PlannedRow; clinicianId: string; entry: any; holder: any }

const word = (value: any): string => String(value ?? "").trim().toLowerCase();
const isTraining = (entry: any): boolean => entry?.category === "training";
const ukDate = (day: string): string => day.split("-").reverse().join("/");

export async function planBulk(rows: BulkRow[]): Promise<Plan[]> {
  const catalogue = await activeCatalogue();
  const people = new Map<string, { clinician: any; docs: any[] }>();
  for (const id of new Set(rows.map((r) => r.clinicianId))) {
    const [clinician, docs] = await Promise.all([
      (Clinician as any).findById(id).lean(), (ClinicianComplianceDoc as any).find({ clinician: id }).lean(),
    ]);
    people.set(id, { clinician, docs });
  }

  const rowOf = new Map<string, number>();
  return rows.map((row, index) => {
    const { clinician, docs } = people.get(row.clinicianId)!;
    const entry = catalogue.find((e) => String(e._id) === row.catalogueId);
    const certificateName = isTraining(entry) ? String(row.certificateName ?? "").trim() : "";
    const date = expiryDateFor(entry, row.expiryDate ?? null);
    const expiryDate = "refused" in date ? null : date.expiryDate;

    const key = [row.clinicianId, row.catalogueId, word(certificateName)].join("|");
    const sameAs = rowOf.get(key);
    if (sameAs === undefined) rowOf.set(key, index + 1);

    const problem =
      !clinician ? "This clinician was not found"
      : !entry ? "This document type is not in the active catalogue"
      : !isComplianceFileName(row.fileName) ? `File type not allowed. Allowed types: ${COMPLIANCE_ALLOWED_FILE_TYPES.join(", ")}`
      : Number(row.size) > COMPLIANCE_MAX_FILE_BYTES ? `File too large. Maximum size is ${COMPLIANCE_MAX_FILE_MB}MB`
      : isTraining(entry) && !certificateName ? "Enter the name of the certificate"
      : "refused" in date ? date.refused
      : sameAs !== undefined ? `Row ${sameAs} is for the same clinician and document`
      : null;

    const view: PlannedRow = {
      row: index + 1, problem, notes: [], clinicianName: clinician?.fullName ?? "", document: entry?.name ?? "",
      certificateName, expiryDate, fileName: row.fileName, status: isPastExpiry({ expiryDate }) ? "expired" : "approved",
    };
    if (problem) return { view, clinicianId: row.clinicianId, entry, holder: null };

    const { current, status } = documentState(entry, docs);
    if (view.status === "expired") view.notes.push("This date has passed: the document will show as expired");
    if (isTraining(entry)) {
      if (current?.noFileOnRecord) view.notes.push('Replaces the entry with "no file on record"');
      return { view, clinicianId: row.clinicianId, entry, holder: current };
    }
    // The file goes to an entry that has none. Any other upload is a record of its own: the earlier one is kept.
    const own = docs.filter((d) => String(d.catalogueId) === row.catalogueId && !d.fileUrl);
    const holder = own.find((d) => d.noFileOnRecord) ?? own.find((d) => d.status === "missing") ?? null;
    if (holder?.noFileOnRecord) view.notes.push('Adds the file to the entry with "no file on record"');
    else if (status === "approved") {
      const until = current.expiryDate ? `valid until ${ukDate(current.expiryDate)}` : "valid with no expiry date";
      const outlasts = !current.expiryDate || (expiryDate && current.expiryDate > expiryDate);
      view.notes.push(outlasts ? `The document on record is ${until}, longer than this one, and stays the current one` : `Renews the document that is ${until}`);
    }
    return { view, clinicianId: row.clinicianId, entry, holder };
  });
}

const before = (record: any) =>
  record && { status: record.status, expiryDate: record.expiryDate, noFileOnRecord: record.noFileOnRecord };

/**
 * Writes the planned rows; `files[i]` and `decision` are the stored file of row i and the approval. Returns what
 * was written, for the audit entry. When a write fails, what was written before it is taken back.
 */
export async function saveBulk(plans: Plan[], files: any[], decision: any, uploadedBy: string | null) {
  const Doc = ClinicianComplianceDoc as any;
  const Certificate = ComplianceCertificate as any;
  const undo: Array<() => Promise<unknown>> = [];
  const documents: any[] = [];
  const holders = new Map<string, any>(); // the document that a clinician's certificates are under

  try {
    for (const [i, { view, clinicianId, entry, holder }] of plans.entries()) {
      const link = { clinician: clinicianId, catalogueId: entry._id, docName: entry.name, docKey: entry._id };
      const content = { ...files[i], ...decision, expiryDate: view.expiryDate, noFileOnRecord: false, uploadedBy };
      const written = { clinicianId, document: entry.name, fileName: view.fileName, expiryDate: view.expiryDate };

      if (isTraining(entry)) {
        const key = `${clinicianId}|${entry._id}`;
        let parent = holders.get(key) ?? holder;
        if (!parent) {
          parent = await Doc.create({ ...link, status: "missing", uploadedBy });
          undo.push(() => Doc.findByIdAndDelete(parent._id));
        } else if (!holders.has(key)) {
          undo.push(() => Doc.findByIdAndUpdate(parent._id, parent));
        }
        holders.set(key, parent);
        const certificate = await Certificate.create({ document: parent._id, name: view.certificateName, ...content });
        undo.push(() => Certificate.findByIdAndDelete(certificate._id));
        documents.push({ ...written, docId: parent._id, certificateId: certificate._id, certificateName: view.certificateName, before: before(holder) });
      } else if (holder) {
        await Doc.findByIdAndUpdate(holder._id, content);
        undo.push(() => Doc.findByIdAndUpdate(holder._id, holder));
        documents.push({ ...written, docId: holder._id, before: before(holder) });
      } else {
        const doc = await Doc.create({ ...link, ...content });
        undo.push(() => Doc.findByIdAndDelete(doc._id));
        documents.push({ ...written, docId: doc._id, before: null });
      }
    }
    for (const parent of holders.values()) await syncFromCertificates(parent._id);
  } catch (err) {
    for (const step of undo.reverse()) await step().catch((e: any) => console.error("[compliance] a bulk upload could not be taken back:", e.message));
    throw err;
  }

  const clinicians = [...new Set(plans.map((p) => p.clinicianId))];
  const gphcExpiry: any[] = [];
  for (const { clinicianId, entry } of plans) {
    const change = await applyGphcExpiry(clinicianId, entry);
    if (change) gphcExpiry.push({ clinicianId, ...change });
  }
  for (const id of clinicians) await recalcCompliancePercentage(id);
  return { documents, clinicians: clinicians.length, gphcExpiry };
}
