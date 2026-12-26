/**
 * controllers/complianceCertificateController.ts: the certificates under one of a clinician's
 * documents, each with its own file, expiry date and review (CMP 04). Mounted under
 * /api/v1/compliance/clinicians/:id/documents/:docId/certificates.
 */
import { Request, Response, NextFunction } from "express";
import ComplianceCertificate from "../models/ComplianceCertificate.js";
import { logAudit } from "../middleware/auditLogger.js";
import { complianceView, userIdOf } from "../lib/complianceAccess.js";
import { documentOf, storeComplianceFile, reviewState, decision, removeStoredFile, NOT_REVIEWED } from "./clinicianComplianceController.js";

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

const plain = (record: any) => JSON.parse(JSON.stringify(record));

export const listCertificates = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const doc = await documentOf(req, res);
    if (!doc) return;
    const certificates = await ComplianceCertificate.find({ document: doc._id }).lean();
    res.json({ certificates: certificates.map((c: any) => complianceView(c, (req as any).user)), total: certificates.length });
  } catch (err) {
    next(err);
  }
};

export const addCertificate = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const doc = await documentOf(req, res);
    if (!doc) return;
    const stored = await storeComplianceFile(req, String(req.params.id));
    if ("refused" in stored) return res.status(400).json({ message: stored.refused });
    if (!stored.file) return res.status(400).json({ message: "The certificate file is required" });

    const saved: any = await ComplianceCertificate.create({
      document: doc._id, name: req.body.name, expiryDate: req.body.expiryDate ?? null,
      status: "uploaded", uploadedBy: userIdOf((req as any).user), ...stored.file,
    });
    await audit(req, "CREATE_COMPLIANCE_CERTIFICATE", saved, `Added certificate "${saved.name}" to "${doc.docName}"`, null, plain(saved));
    res.status(201).json({ certificate: complianceView(saved, (req as any).user) });
  } catch (err) {
    next(err);
  }
};

/** A changed name, date or file is reviewed again. */
export const updateCertificate = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const found = await certificateOf(req, res);
    if (!found) return;
    const { certificate } = found;
    const stored = await storeComplianceFile(req, String(req.params.id));
    if ("refused" in stored) return res.status(400).json({ message: stored.refused });

    const { name, expiryDate } = req.body;
    const updated: any = await ComplianceCertificate.findByIdAndUpdate(certificate._id, {
      ...(name !== undefined && { name }),
      ...(expiryDate !== undefined && { expiryDate }),
      ...(stored.file && { ...stored.file, noFileOnRecord: false, uploadedBy: userIdOf((req as any).user) }),
      ...NOT_REVIEWED,
      status: "uploaded",
    }, { new: true });
    await audit(req, "UPDATE_COMPLIANCE_CERTIFICATE", certificate, `Updated certificate "${updated.name}"`, certificate, plain(updated));
    res.json({ certificate: complianceView(updated, (req as any).user) });
  } catch (err) {
    next(err);
  }
};

const review = (status: "approved" | "rejected") => async (req: Request, res: Response, next: NextFunction) => {
  try {
    const found = await certificateOf(req, res);
    if (!found) return;
    const { certificate } = found;
    const updated: any = await ComplianceCertificate.findByIdAndUpdate(certificate._id, decision(req, status), { new: true });
    const approved = status === "approved";
    await audit(req, approved ? "APPROVE_COMPLIANCE_CERTIFICATE" : "REJECT_COMPLIANCE_CERTIFICATE", certificate,
      `${approved ? "Approved" : "Rejected"} certificate "${certificate.name}"${approved ? "" : ` — reason: ${req.body.reason}`}`,
      reviewState(certificate), reviewState(updated));
    res.json({ certificate: complianceView(updated, (req as any).user) });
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
    const { certificate } = found;
    await ComplianceCertificate.findByIdAndDelete(certificate._id);
    await audit(req, "DELETE_COMPLIANCE_CERTIFICATE", certificate, `Deleted certificate "${certificate.name}"`, certificate, null);
    await removeStoredFile(certificate);
    res.json({ message: "Certificate deleted" });
  } catch (err) {
    next(err);
  }
};
