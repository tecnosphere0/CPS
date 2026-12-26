/**
 * lib/complianceFiles.ts: the stored files of compliance documents and certificates (CMP 11).
 *
 * A file is opened in two steps. A checked request returns a link; the link carries a signed token for
 * one file and one user, works for COMPLIANCE_FILE_LINK_SECONDS, and is only accepted together with that
 * user's session. Each opening is written to `compliance_file_access_log` before the file is sent.
 */
import crypto from "crypto";
import fs from "fs";
import path from "path";
import jwt from "jsonwebtoken";
import { query } from "../config/db.js";
import { storageService, isInternallyStoredUrl, UPLOADS_DIR } from "../services/storageService.js";
import { isComplianceFileName } from "../middleware/upload.js";
import { COMPLIANCE_ALLOWED_FILE_TYPES, COMPLIANCE_FILE_LINK_SECONDS } from "../config/clinicianConfig.js";

/** Compliance files are kept in their own folder, which /uploads never serves. */
export const COMPLIANCE_FOLDER = "compliance";

export interface FileLink {
  userId: string;
  documentId: string;
  certificateId?: string;
  download?: boolean;
}

/** Its own key, so that a link is never accepted as a session token or the other way round. */
const linkKey = () => crypto.createHmac("sha256", String(process.env.JWT_SECRET)).update("compliance-file-link").digest("hex");

export function signFileLink(link: FileLink, seconds: number = COMPLIANCE_FILE_LINK_SECONDS): string {
  return jwt.sign({ ...link }, linkKey(), { algorithm: "HS256", expiresIn: seconds });
}

/** The link, or null when it is not genuine or its time is over. */
export function readFileLink(token: string): FileLink | null {
  try {
    return jwt.verify(token, linkKey(), { algorithms: ["HS256"] }) as unknown as FileLink;
  } catch {
    return null;
  }
}

export async function logFileAccess(entry: {
  userId: string; documentId: string; certificateId?: string; clinicianId: string;
  docName: string; fileName: string; action: "open" | "download";
}): Promise<void> {
  await query(
    `INSERT INTO compliance_file_access_log (user_id, document_id, certificate_id, clinician_id, doc_name, file_name, action)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [entry.userId, entry.documentId, entry.certificateId ?? null, entry.clinicianId, entry.docName, entry.fileName, entry.action]
  );
}

/** Where a record's file is stored: the path under uploads, or the address in the object store. */
export const storedPathOf = (record: any): string => record.storagePath || storageService.storedPathFromUrl(record.fileUrl || "");

/**
 * True when a file under /uploads belongs to compliance: it is in the compliance folder, or it was
 * uploaded before the folder existed and a document or certificate points at it.
 */
export async function isComplianceFile(fullPath: string): Promise<boolean> {
  // The real path, so that another spelling of the folder (case, a trailing dot, a link) is not a way round.
  const relative = path.relative(fs.realpathSync.native(UPLOADS_DIR), fs.realpathSync.native(fullPath)).replace(/\\/g, "/");
  if (relative.split("/")[0].toLowerCase() === COMPLIANCE_FOLDER) return true;
  return fileInUse(relative);
}

/** Whether a document or certificate, of someone other than `exceptClinician`, points at this file. */
export async function fileInUse(stored: string, exceptClinician: string | null = null): Promise<boolean> {
  const { rows } = await query(
    `SELECT 1 FROM (
       SELECT clinician_id, storage_path, file_url FROM clinician_compliance_docs
       UNION ALL
       SELECT d.clinician_id, c.storage_path, c.file_url
         FROM compliance_certificates c JOIN clinician_compliance_docs d ON d.id = c.document_id
     ) f
     WHERE (f.storage_path = $1 OR f.file_url = $1 OR right(f.file_url, length($1) + 9) = '/uploads/' || $1)
       AND ($2::uuid IS NULL OR f.clinician_id <> $2::uuid)
     LIMIT 1`,
    [stored, exceptClinician]
  );
  return rows.length > 0;
}

/**
 * Why a request may not record `fileUrl` as this clinician's file, or null when it may. Whoever may open
 * a record may open its file, so a record must not be pointed at a file that is someone else's.
 */
export async function fileUrlRefusal(fileUrl: string, clinicianId: string, byClinician: boolean): Promise<string | null> {
  if (!isInternallyStoredUrl(fileUrl)) return "fileUrl must reference an internally-stored file";
  if (!isComplianceFileName(fileUrl.split(/[?#]/)[0])) return `File type not allowed. Allowed types: ${COMPLIANCE_ALLOWED_FILE_TYPES.join(", ")}`;
  // Without an object store a browser never holds the address of a file it has just uploaded.
  const driver = String(process.env.STORAGE_DRIVER || "local").toLowerCase();
  if (byClinician && driver === "local") return "Upload the file itself; fileUrl is not accepted";
  // The driver decides what an address looks like, so both forms are looked up.
  const forms = [fileUrl, fileUrl.split("/uploads/").pop()!.split(/[?#]/)[0]].map((form) => {
    try { return decodeURIComponent(form); } catch { return form; }
  });
  for (const form of new Set(forms)) {
    if (await fileInUse(form, clinicianId)) return "This file belongs to another clinician";
  }
  return null;
}
