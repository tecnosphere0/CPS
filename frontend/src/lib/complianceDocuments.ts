/** What the compliance screens share: the file rules, and how the documents of a clinician are laid out. */

export const COMPLIANCE_FILE_TYPES = ["pdf", "jpg", "jpeg", "png", "doc", "docx"];
export const COMPLIANCE_MAX_MB = 25;
export const COMPLIANCE_ACCEPT = COMPLIANCE_FILE_TYPES.map((t) => `.${t}`).join(",");
export const COMPLIANCE_FILE_HINT = `Accepted: PDF, JPG, PNG, DOC, DOCX · Max ${COMPLIANCE_MAX_MB} MB`;

export interface ComplianceRow {
  _id: string;
  name: string;
  category?: string;
  mandatory?: boolean;
  expirable?: boolean | null;
  /** An upload needs an expiry date. */
  dateRequired?: boolean;
  clinicianCanUpload?: boolean;
  status: string;
  expiring?: boolean;
  expiryDate?: string | null;
  docId?: string | null;
  hasFile?: boolean;
  /** Imported from the tracker: it counts, and its file is still to be collected (CMP 12). */
  noFileOnRecord?: boolean;
  fileName?: string | null;
  uploadedAt?: string | null;
  rejectReason?: string | null;
  /** The file and date as they are now, for those who review. */
  version?: string;
  /** A later upload than the one that counts. */
  renewal?: { docId: string; version?: string; status: string; expiryDate?: string | null; hasFile?: boolean; rejectReason?: string } | null;
  /** Not a document of the catalogue. */
  other?: boolean;
}

export interface ComplianceSection { _id: string; name: string; docs: ComplianceRow[]; approved: number }

const section = (_id: string, name: string, docs: ComplianceRow[]): ComplianceSection =>
  ({ _id, name, docs, approved: docs.filter((d) => d.status === "approved").length });

/** The required documents first, then what the assigned groups add to them, then everything else on file. */
export function complianceSections(checklist: ComplianceRow[] = [], groups: any[] = [], docs: any[] = []): ComplianceSection[] {
  const shown = new Set(checklist.map((d) => d._id));
  const sections = [section("required", "Required documents", checklist)];
  for (const group of groups) {
    const extra = group.docs.filter((d: ComplianceRow) => !shown.has(d._id));
    extra.forEach((d: ComplianceRow) => shown.add(d._id));
    sections.push(section(String(group._id), group.name, extra));
  }
  const other = docs.filter((d) => !shown.has(d.catalogueId)).map((d) => ({ ...d, name: d.docName, docId: d._id, other: true }));
  sections.push(section("other", "Other documents", other));
  return sections.filter((s) => s.docs.length > 0);
}

/** The upload that waits for a decision: the document itself, or the renewal of one that still counts. */
export function waitingForReview(row: ComplianceRow): { docId: string; version?: string; expiryDate?: string | null } | null {
  if (row.renewal) return row.renewal.status === "uploaded" ? row.renewal : null;
  return row.status === "uploaded" && row.docId ? { docId: row.docId, version: row.version, expiryDate: row.expiryDate } : null;
}

/**
 * What the decision is about: the version the reviewer opened, or the one on screen when they did not open it.
 * The server refuses the decision when a later file has taken its place.
 */
export const reviewedVersion = (opened: Record<string, string>, id: string, onScreen?: string): string => opened[id] ?? onScreen ?? "";

/** A clinician uploads what is missing, rejected, expired or about to expire, unless their upload is being reviewed. */
export const clinicianMayUpload = (row: ComplianceRow): boolean =>
  row.clinicianCanUpload !== false && !waitingForReview(row) && (row.status !== "approved" || Boolean(row.expiring));

/** Several certificates, each with its own expiry date, are kept under a training document. */
export const hasCertificates = (row: ComplianceRow): boolean => row.category === "training" && !row.other;

/** What to say about a file or a missing date before it is sent, or null when it can be sent. */
export function uploadProblem(file: File | null | undefined, expiryDate: string, needsDate: boolean): string | null {
  if (!file) return "Choose a file";
  if (!COMPLIANCE_FILE_TYPES.includes(file.name.split(".").pop()!.toLowerCase())) return "File type not allowed. Use PDF, JPG, PNG, DOC or DOCX";
  if (file.size > COMPLIANCE_MAX_MB * 1024 * 1024) return `File too large. Maximum size is ${COMPLIANCE_MAX_MB} MB`;
  return needsDate && !expiryDate ? "Enter the expiry date" : null;
}
