/** Bulk upload (CMP 03): the rows as they are filled in, before the server checks them. */
import { COMPLIANCE_MAX_MB, uploadProblem } from "./complianceDocuments";

export const BULK_MAX_FILES = 50;
export const BULK_MAX_MB = 250;

export interface BulkDraft {
  key: string;
  file: File;
  clinicianId: string;
  catalogueId: string;
  certificateName: string;
  expiryDate: string;
}

export interface CatalogueEntry { _id: string; name: string; category?: string; expirable?: boolean | null; active?: boolean }

/** A row as the server sees it: what saving it does, or why it cannot be saved. */
export interface PlannedRow {
  row: number;
  problem: string | null;
  notes: string[];
  clinicianName: string;
  document: string;
  certificateName: string;
  expiryDate: string | null;
  fileName: string;
  status: "approved" | "expired";
}

let nextKey = 0;

/** A row for a file. The clinician and document are chosen by the user: they are never read from the file name. */
export const newDraft = (file: File, chosen: Partial<BulkDraft> = {}): BulkDraft =>
  ({ key: `row-${++nextKey}`, file, clinicianId: "", catalogueId: "", certificateName: "", expiryDate: "", ...chosen });

/** Adds a row for each file that can be sent, and says why the others cannot. */
export function addFiles(drafts: BulkDraft[], files: File[]): { drafts: BulkDraft[]; refused: string[] } {
  const next = [...drafts];
  const refused: string[] = [];
  let bytes = drafts.reduce((sum, d) => sum + d.file.size, 0);
  for (const file of files) {
    const problem = uploadProblem(file, "", false)
      ?? (next.length >= BULK_MAX_FILES ? `One bulk upload can hold ${BULK_MAX_FILES} files` : null)
      ?? (bytes + file.size > BULK_MAX_MB * 1024 * 1024 ? `One bulk upload can hold ${BULK_MAX_MB} MB` : null);
    if (problem) { refused.push(`${file.name}: ${problem}`); continue; }
    bytes += file.size;
    next.push(newDraft(file));
  }
  return { drafts: next, refused };
}

/** What must still be filled in before the row can be previewed, or null. */
export function draftProblem(draft: BulkDraft, entry: CatalogueEntry | undefined): string | null {
  if (!draft.clinicianId) return "Choose the clinician";
  if (!entry) return "Choose the document type";
  if (entry.category === "training" && !draft.certificateName.trim()) return "Enter the name of the certificate";
  if (entry.expirable && !draft.expiryDate) return "Enter the expiry date";
  return null;
}

export const BULK_FILE_HINT = `PDF, JPG, PNG, DOC, DOCX · up to ${COMPLIANCE_MAX_MB} MB each · ${BULK_MAX_FILES} files and ${BULK_MAX_MB} MB in one upload`;
