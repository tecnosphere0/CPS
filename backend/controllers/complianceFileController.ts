/**
 * controllers/complianceFileController.ts: opening a compliance file (CMP 11).
 * A link is asked for, then opened; both steps check that this user may open this file.
 */
import { Request, Response, NextFunction } from "express";
import path from "path";
import ClinicianComplianceDoc from "../models/ClinicianComplianceDoc.js";
import ComplianceCertificate from "../models/ComplianceCertificate.js";
import ComplianceDocument from "../models/ComplianceDocument.js";
import { logAudit } from "../middleware/auditLogger.js";
import { detectFileSignature } from "../middleware/upload.js";
import { complianceClinician, maySeeEntry, userIdOf } from "../lib/complianceAccess.js";
import { signFileLink, readFileLink, logFileAccess, readStoredFile, storedPathOf } from "../lib/complianceFiles.js";
import { COMPLIANCE_FILE_LINK_SECONDS } from "../config/clinicianConfig.js";

interface OpenedFile { clinicianId: string; docName: string; record: any }

const refusal = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

/** The document or certificate, once this user is allowed to open its file. */
async function openable(req: Request, documentId: string, certificateId?: string, clinicianId?: string): Promise<OpenedFile> {
  // The role and the record are checked before anything is said about whether the document exists.
  if (clinicianId) await complianceClinician(req, clinicianId, { file: true });
  const doc: any = await (ClinicianComplianceDoc as any).findById(documentId).lean();
  if (!doc || (clinicianId && doc.clinician !== clinicianId)) throw refusal(404, "Document not found");
  if (!clinicianId) await complianceClinician(req, doc.clinician, { file: true });
  const entry = doc.catalogueId ? await (ComplianceDocument as any).findById(doc.catalogueId).lean() : null;
  if (!maySeeEntry(entry, (req as any).user)) throw refusal(404, "Document not found");
  if (!certificateId) return { clinicianId: doc.clinician, docName: doc.docName, record: doc };
  const certificate: any = await (ComplianceCertificate as any).findById(certificateId).lean();
  if (!certificate || certificate.document !== doc._id) throw refusal(404, "Certificate not found");
  return { clinicianId: doc.clinician, docName: `${doc.docName}: ${certificate.name}`, record: certificate };
}

// 503: there is no private store (services/privateStorage.ts); the message is written for the user.
const answer = (err: any, res: Response, next: NextFunction) =>
  err.statusCode && (err.statusCode < 500 || err.statusCode === 503) ? res.status(err.statusCode).json({ message: err.message }) : next(err);

/** POST .../file-link: the address the file can be opened at, for this user, for a short time. */
export const createFileLink = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id, docId, certificateId } = req.params as Record<string, string>;
    const { record } = await openable(req, docId, certificateId, id);
    if (!record.fileUrl) return res.status(404).json({ message: "There is no file on record" });
    const token = signFileLink({ userId: userIdOf((req as any).user), documentId: docId, certificateId, download: req.body.download });
    res.status(201).json({ url: `/v1/compliance/files/${token}`, fileName: record.fileName || null, expiresInSeconds: COMPLIANCE_FILE_LINK_SECONDS });
  } catch (err) {
    answer(err, res, next);
  }
};

const SHOWN_IN_BROWSER = ["application/pdf", "image/png", "image/jpeg"];

/** GET /files/:token */
export const openFile = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const link = readFileLink(String(req.params.token));
    const userId = userIdOf((req as any).user);
    // A link that is genuine and someone else's: it was passed on, or taken. An old one says nothing about anybody.
    if (link && link.userId !== userId) {
      await logAudit(req as any, "ACCESS_DENIED", "Compliance", {
        resourceId: link.certificateId ?? link.documentId, status: "forbidden",
        detail: "Access denied to a compliance file: the link was made for another user", before: { linkMadeFor: link.userId },
      });
    }
    if (!link || link.userId !== userId) return res.status(403).json({ code: "LINK_EXPIRED", message: "This link has expired. Open the file again from the document." });

    const { clinicianId, docName, record } = await openable(req, link.documentId, link.certificateId);
    const file = await readStoredFile(record);
    if (!file) return res.status(404).json({ message: "File not found" });

    const fileName = record.fileName || path.basename(storedPathOf(record));
    // Nothing is sent unless the opening is on record.
    await logFileAccess({
      userId, clinicianId, docName, fileName, documentId: link.documentId, certificateId: link.certificateId,
      action: link.download ? "download" : "open",
    });

    const type = detectFileSignature(file, fileName)?.mime ?? "application/octet-stream";
    const place = !link.download && SHOWN_IN_BROWSER.includes(type) ? "inline" : "attachment";
    res.setHeader("Content-Type", type);
    res.setHeader("Content-Disposition",
      `${place}; filename="${fileName.replace(/[^a-zA-Z0-9._-]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(fileName).replace(/['()*]/g, (c: string) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.send(file);
  } catch (err) {
    answer(err, res, next);
  }
};
