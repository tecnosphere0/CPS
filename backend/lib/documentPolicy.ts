/**
 * lib/documentPolicy.ts — §10.7 document repository rules.
 *
 * Single source of truth for the client-document repository:
 *  - allowed file types (reused from the AUTH 14 upload allowlist),
 *  - a max size of 25MB per file,
 *  - retention aligned to the existing 7-year leaver-anonymisation policy
 *    (reuses authConfig.gdpr.anonymiseAfterYears — no new scheduler is created).
 *
 * The live document repository stores file METADATA + a storage URL (files are
 * uploaded client-side to storage), so these rules validate the declared
 * metadata. Byte-accurate size enforcement belongs at the storage layer.
 */
import authConfig from "../config/authConfig.js";

export const MAX_DOCUMENT_SIZE_MB = 25;
export const MAX_DOCUMENT_SIZE_BYTES = MAX_DOCUMENT_SIZE_MB * 1024 * 1024;

/** Common document types — PDF, Office docs, images, CSV/TXT (reused AUTH 14 allowlist). */
export const ALLOWED_DOCUMENT_MIME_TYPES: string[] = [...authConfig.uploads.allowedMimeTypes];
export const ALLOWED_DOCUMENT_EXTENSIONS: string[] = [...authConfig.uploads.allowedExtensions];

/** Retention period in calendar years, aligned to the 7-year leaver anonymisation. */
export const DOCUMENT_RETENTION_YEARS = authConfig.gdpr.anonymiseAfterYears;

const extOf = (fileName: string): string => {
  const m = /\.[^.\/\\]+$/.exec(String(fileName || "").trim().toLowerCase());
  return m ? m[0] : "";
};

/**
 * Compute the retention cut-off for a document uploaded at `from`, mirroring the
 * GDPR anonymisation cutoff logic (calendar years) but counting forward.
 */
export const computeRetainUntil = (from: Date = new Date()): Date => {
  const d = new Date(from);
  d.setFullYear(d.getFullYear() + DOCUMENT_RETENTION_YEARS);
  return d;
};

export interface DocumentFileMeta {
  fileName?: unknown;
  mimeType?: unknown;
  fileSize?: unknown;
}

/**
 * Validate a single document's declared metadata against the §10.7 rules.
 * Returns an array of { field, message } violations (empty = valid), so callers
 * can surface them as a standard VALIDATION_ERROR.
 */
export const validateDocumentFile = (
  meta: DocumentFileMeta,
  { requireFileName = true }: { requireFileName?: boolean } = {}
): { field: string; message: string }[] => {
  const errors: { field: string; message: string }[] = [];

  const fileName = typeof meta.fileName === "string" ? meta.fileName.trim() : "";
  if (requireFileName && !fileName) {
    errors.push({ field: "fileName", message: "fileName is required" });
  }

  if (fileName) {
    const ext = extOf(fileName);
    if (!ext || !ALLOWED_DOCUMENT_EXTENSIONS.includes(ext)) {
      errors.push({
        field: "fileName",
        message: `File type '${ext || "unknown"}' is not allowed. Allowed: ${ALLOWED_DOCUMENT_EXTENSIONS.join(", ")}`,
      });
    }
  }

  const mimeType = typeof meta.mimeType === "string" ? meta.mimeType.trim().toLowerCase() : "";
  if (mimeType && !ALLOWED_DOCUMENT_MIME_TYPES.includes(mimeType)) {
    errors.push({ field: "mimeType", message: `MIME type '${mimeType}' is not allowed.` });
  }

  if (meta.fileSize !== undefined && meta.fileSize !== null && meta.fileSize !== "") {
    const size = Number(meta.fileSize);
    if (Number.isNaN(size) || size < 0) {
      errors.push({ field: "fileSize", message: "fileSize must be a non-negative number" });
    } else if (size > MAX_DOCUMENT_SIZE_BYTES) {
      errors.push({
        field: "fileSize",
        message: `File exceeds the maximum size of ${MAX_DOCUMENT_SIZE_MB}MB`,
      });
    }
  }

  return errors;
};
