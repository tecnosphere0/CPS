/**
 * controllers/complianceCertificateController.ts: the certificates under one of a clinician's
 * documents, each with its own file, expiry date and review (CMP 04). Mounted under
 * /api/v1/compliance/clinicians/:id/documents/:docId/certificates.
 */
import { Request, Response, NextFunction } from "express";
import ComplianceCertificate from "../models/ComplianceCertificate.js";
import { inTransaction, query } from "../config/db.js";
import { logAudit } from "../middleware/auditLogger.js";
import { maySeeEntry, uploadRefusal, userIdOf } from "../lib/complianceAccess.js";
import { recalcCompliancePercentage, syncFromCertificates } from "../lib/clinicianCompliance.js";
import { decisionRefusal, expiryDateFor, sendRejection, syncGphcExpiry } from "../lib/complianceReview.js";
import {
  documentOf, entryOf, present, storeComplianceFile, reviewState, decision, removeStoredFile, wholeCatalogue, NOT_REVIEWED,
} from "./clinicianComplianceController.js";

/** The document and certificate in the URL; answers 404 / 403 itself and returns null when they do not belong together. */
async function certificateOf(req: Request, res: Response): Promise<{ doc: any; certificate: any } | null> {
  const doc = await documentOf(req, res);
  if (!doc) return null;
  const certificate: any = await ComplianceCertificate.findById(String(req.params.certificateId)).lean();
  if (!certificate || certificate.document !== doc._id) {
    res.status(404).json({ message: "Certificate not found" });
    return null;
  }
  return { doc, certificate };
}

const audit = (req: Request, action: string, certificate: any, detail: string, before: any, after: any) =>
  logAudit(req as any, action, "ComplianceCertificate", {
    resourceId: certificate._id, clinician_id: String(req.params.id), detail, before, after,
  });

/** A change to a certificate changes the document it is under, and with it the percentage (CMP 04, CMP 05). */
async function updateDocument(req: Request, doc: any, entry: any): Promise<void> {
  const updated = await syncFromCertificates(doc._id);
  if (updated?.status !== doc.status || updated?.expiryDate !== doc.expiryDate) {
    await logAudit(req as any, "UPDATE_CLINICIAN_COMPLIANCE_DOC", "ClinicianComplianceDoc", {
      resourceId: doc._id, clinician_id: String(req.params.id), detail: `"${doc.docName}" follows its certificates`,
      before: { status: doc.status, expiryDate: doc.expiryDate }, after: { status: updated?.status, expiryDate: updated?.expiryDate },
    });
  }
  if (updated?.status === "approved") await syncGphcExpiry(req, String(req.params.id), entry);
  await recalcCompliancePercentage(String(req.params.id));
}

const plain = (record: any) => JSON.parse(JSON.stringify(record));

export const listCertificates = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const doc = await documentOf(req, res);
    if (!doc) return;
    const entry = entryOf(doc, await wholeCatalogue());
    if (!maySeeEntry(entry, (req as any).user)) return res.status(404).json({ message: "Doc not found" });
    const certificates = await ComplianceCertificate.find({ document: doc._id }).lean();
    res.json({ certificates: certificates.map((c: any) => present(c, entry, (req as any).user)), total: certificates.length });
  } catch (err) {
    next(err);
  }
};

/** Saves an uploaded file as a certificate of its own, and answers with it. */
async function createCertificate(req: Request, res: Response, doc: any, entry: any, fields: { name: string; expiryDate: string | null }) {
  const stored = await storeComplianceFile(req, String(req.params.id));
  if ("refused" in stored) return res.status(400).json({ message: stored.refused });
  if (!stored.file) return res.status(400).json({ message: "The certificate file is required" });
  const saved: any = await ComplianceCertificate.create({
    document: doc._id, ...fields, status: "uploaded", uploadedBy: userIdOf((req as any).user), ...stored.file,
  });
  await audit(req, "CREATE_COMPLIANCE_CERTIFICATE", saved, `Added certificate "${saved.name}" to "${doc.docName}"`, null, plain(saved));
  await updateDocument(req, doc, entry);
  return res.status(201).json({ certificate: present(saved, entry, (req as any).user) });
}

export const addCertificate = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const doc = await documentOf(req, res);
    if (!doc) return;
    const entry = entryOf(doc, await wholeCatalogue());
    const mayNot = uploadRefusal(entry, (req as any).user);
    if (mayNot) return res.status(403).json({ message: mayNot });
    const date = expiryDateFor(entry, req.body.expiryDate ?? null);
    if ("refused" in date) return res.status(400).json({ message: date.refused });
    await createCertificate(req, res, doc, entry, { name: req.body.name, expiryDate: date.expiryDate });
  } catch (err) {
    next(err);
  }
};

/**
 * A changed name, date or file is reviewed again. A new file for an approved or expired certificate is a
 * renewal: a certificate of its own, so that the earlier one counts until it expires.
 */
export const updateCertificate = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const found = await certificateOf(req, res);
    if (!found) return;
    const { doc, certificate } = found;
    const entry = entryOf(doc, await wholeCatalogue());
    const mayNot = uploadRefusal(entry, (req as any).user);
    if (mayNot) return res.status(403).json({ message: mayNot });
    const hasNewFile = Boolean((req as any).file?.buffer || req.body.fileUrl);
    const isRenewal = hasNewFile && ["approved", "expired"].includes(certificate.status);

    const name = req.body.name ?? certificate.name;
    const date = expiryDateFor(entry, req.body.expiryDate !== undefined ? req.body.expiryDate : isRenewal ? null : certificate.expiryDate);
    if ("refused" in date) return res.status(400).json({ message: date.refused });
    if (isRenewal) { await createCertificate(req, res, doc, entry, { name, expiryDate: date.expiryDate }); return; }

    const stored = await storeComplianceFile(req, String(req.params.id));
    if ("refused" in stored) return res.status(400).json({ message: stored.refused });
    const updated: any = await ComplianceCertificate.findByIdAndUpdate(certificate._id, {
      name, expiryDate: date.expiryDate,
      ...(stored.file && { ...stored.file, noFileOnRecord: false, uploadedBy: userIdOf((req as any).user) }),
      ...NOT_REVIEWED,
      status: "uploaded",
    }, { new: true });
    await audit(req, "UPDATE_COMPLIANCE_CERTIFICATE", certificate, `Updated certificate "${updated.name}"`, certificate, plain(updated));
    await updateDocument(req, doc, entry);
    res.json({ certificate: present(updated, entry, (req as any).user) });
  } catch (err) {
    next(err);
  }
};

const review = (status: "approved" | "rejected") => async (req: Request, res: Response, next: NextFunction) => {
  try {
    const approved = status === "approved";
    const catalogue = await wholeCatalogue();
    const reviewed = await inTransaction(async () => {
      await query("SELECT 1 FROM compliance_certificates WHERE id = $1 FOR UPDATE", [req.params.certificateId]);
      const found = await certificateOf(req, res);
      if (!found) return null;
      const { doc, certificate } = found;
      const refuse = (code: number, message: string) => { res.status(code).json({ message }); return null; };
      const refused = decisionRefusal(certificate, req.body.version);
      if (refused) return refuse(409, refused);
      const entry = entryOf(doc, catalogue);
      const date = expiryDateFor(entry, req.body.expiryDate !== undefined ? req.body.expiryDate : certificate.expiryDate);
      if (approved && "refused" in date) return refuse(400, date.refused);
      const updated: any = await ComplianceCertificate.findByIdAndUpdate(certificate._id, {
        ...decision(req, status), ...(approved && "expiryDate" in date && { expiryDate: date.expiryDate }),
      }, { new: true });
      return { doc, certificate, entry, updated };
    });
    if (!reviewed) return;
    const { doc, certificate, entry, updated } = reviewed;
    await audit(req, approved ? "APPROVE_COMPLIANCE_CERTIFICATE" : "REJECT_COMPLIANCE_CERTIFICATE", certificate,
      `${approved ? "Approved" : "Rejected"} certificate "${certificate.name}"${approved ? "" : ` — reason: ${req.body.reason}`}`,
      reviewState(certificate), reviewState(updated));
    await updateDocument(req, doc, entry);
    res.json({
      certificate: present(updated, entry, (req as any).user),
      ...(!approved && { emailSent: await sendRejection(res.locals.clinician, `${doc.docName}: ${certificate.name}`, req.body.reason) }),
    });
  } catch (err) {
    next(err);
  }
};
export const approveCertificate = review("approved");
export const rejectCertificate = review("rejected");

export const deleteCertificate = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const found = await certificateOf(req, res);
    if (!found) return;
    const { doc, certificate } = found;
    await ComplianceCertificate.findByIdAndDelete(certificate._id);
    await audit(req, "DELETE_COMPLIANCE_CERTIFICATE", certificate, `Deleted certificate "${certificate.name}"`, certificate, null);
    await removeStoredFile(certificate);
    await updateDocument(req, doc, entryOf(doc, await wholeCatalogue()));
    res.json({ message: "Certificate deleted" });
  } catch (err) {
    next(err);
  }
};
