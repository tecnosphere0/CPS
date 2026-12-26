/**
 * controllers/clinicianComplianceController.ts
 *
 * One clinician's compliance documents (DBS, indemnity, GPhC, ID, RTW, etc.) and the document groups
 * assigned to them. Mounted under /api/v1/compliance/clinicians/:id; the routes check the role and
 * requireComplianceRecord checks the record before anything here runs.
 */

import { Request, Response, NextFunction } from "express";
import ClinicianComplianceDoc    from "../models/ClinicianComplianceDoc.js";
import Clinician                 from "../models/Clinician.js";
import DocumentGroup             from "../models/DocumentGroup.js";
import { logAudit }              from "../middleware/auditLogger.js";
import { evaluateCompliance, recalcCompliancePercentage } from "../lib/clinicianCompliance.js";
import { normalizeId }           from "../lib/ids.js";
import { uploadBufferToStorage, storageService } from "../services/storageService.js";
import { COMPLIANCE_FILE_ROLES, complianceRole, complianceView, isComplianceManager, userIdOf } from "../lib/complianceAccess.js";
import { COMPLIANCE_FOLDER, fileInUse, fileUrlRefusal, storedPathOf } from "../lib/complianceFiles.js";
import ComplianceCertificate from "../models/ComplianceCertificate.js";

/* ─── helpers */
const safeJson = (v: any) => JSON.parse(JSON.stringify(v ?? null));
const toId = (v: any) => normalizeId(v);

const isExpired = (doc: any) => {
  if (!doc?.expiryDate) return false;
  return new Date(doc.expiryDate).getTime() < Date.now();
};

const computeStatusForRead = (doc: any) => {
  if (!doc) return doc;
  if (doc.status === "approved" && isExpired(doc)) {
    return { ...doc, status: "expired", _expiredAuto: true };
  }
  return doc;
};

/** The stored file for an upload, or the refusal to answer with. Shared by documents and certificates. */
export async function storeComplianceFile(req: Request, clinicianId: string): Promise<{ file: any } | { refused: string }> {
  const file = (req as any).file;
  const uploadedAt = new Date().toISOString();
  if (file?.buffer) {
    try {
      const stored = await uploadBufferToStorage({
        buffer: file.buffer, contentType: file.mimetype, fileName: file.originalname, subfolder: COMPLIANCE_FOLDER,
      });
      return { file: { fileUrl: stored.publicUrl, fileName: file.originalname, storagePath: stored.path, bucket: stored.bucket, uploadedAt } };
    } catch (err: any) {
      if (err?.name === "FileValidationError") return { refused: err.message };
      throw err;
    }
  }
  // Direct-to-Blob: the browser sent the file straight to the object store and records its address here.
  const fileUrl = String(req.body.fileUrl || "").trim();
  if (!fileUrl) return { file: null };
  const refused = await fileUrlRefusal(fileUrl, clinicianId, complianceRole((req as any).user) === "clinician");
  if (refused) return { refused };
  return { file: { fileUrl, fileName: String(req.body.fileName || "").trim() || "document", storagePath: fileUrl, bucket: "blob", uploadedAt } };
}

/** A new file starts a new review: the last decision was about the file it replaces. */
export const NOT_REVIEWED = { approvedBy: null, approvedAt: null, rejectedBy: null, rejectedAt: null, rejectReason: "" };

/** The clinician's document in the URL; answers 404 / 403 itself and returns null when it is not theirs. */
export async function documentOf(req: Request, res: Response): Promise<any | null> {
  const doc = await ClinicianComplianceDoc.findById(String(req.params.docId)).lean();
  if (!doc) { res.status(404).json({ message: "Doc not found" }); return null; }
  if (String((doc as any).clinician) !== String(req.params.id)) {
    res.status(403).json({ message: "Doc does not belong to this clinician" });
    return null;
  }
  return doc;
}

/* ─── LIST */
export const getCompliance = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const rows = await ClinicianComplianceDoc.find({ clinician: String(req.params.id) }).lean();
    const docs = rows.map(computeStatusForRead);
    docs.sort((a: any, b: any) => String(a.docName || "").localeCompare(String(b.docName || "")));

    const { percentage } = evaluateCompliance(rows);
    res.json({
      docs:         docs.map((d: any) => complianceView(d, (req as any).user)),
      percentage,
      total:        docs.length,
      expiringSoon: docs.filter((d: any) => {
        if (!d.expiryDate) return false;
        const ms = new Date(d.expiryDate).getTime() - Date.now();
        return ms > 0 && ms < 30 * 24 * 60 * 60 * 1000;
      }).length,
    });
  } catch (err) {
    next(err);
  }
};

/* ─── PERCENTAGE (CMP 05) */
export const getPercentage = async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(evaluateCompliance(await ClinicianComplianceDoc.find({ clinician: String(req.params.id) }).lean()));
  } catch (err) {
    next(err);
  }
};

/* ─── UPSERT (with optional file upload)
   Review #1 (AUTH 14): the status is never taken from the request, so nobody can approve or reject
   here. A clinician sets only the file, docName, docKey and notes; `mandatory` and `expiryDate` from a
   clinician are ignored. */
export const upsertDoc = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id    = String(req.params.id);
    const docId = req.params.docId;
    const body  = req.body;
    const isClinician = !isComplianceManager((req as any).user);
    const self = userIdOf((req as any).user);

    let existing: any = null;
    if (docId !== "new") {
      existing = await ClinicianComplianceDoc.findById(docId).lean();
      if (existing && String(existing.clinician) !== id) {
        return res.status(403).json({ message: "Doc does not belong to this clinician" });
      }
    }

    const stored = await storeComplianceFile(req, id);
    if ("refused" in stored) return res.status(400).json({ message: stored.refused });

    const docData: any = {
      clinician:  id,
      docName:    body.docName ?? existing?.docName ?? "",
      docKey:     body.docKey  ?? existing?.docKey  ?? "",
      notes:      body.notes   ?? existing?.notes   ?? "",
      mandatory:  isClinician
        ? (existing?.mandatory ?? true)
        : (typeof body.mandatory !== "undefined"
            ? (body.mandatory === true || body.mandatory === "true")
            : (existing?.mandatory ?? true)),
      expiryDate: isClinician
        ? (existing?.expiryDate ?? null)
        : (body.expiryDate ?? existing?.expiryDate ?? null),
      uploadedBy: stored.file || !existing ? self : existing.uploadedBy,
    };

    if (stored.file) {
      Object.assign(docData, stored.file, NOT_REVIEWED, { status: "uploaded" });
    } else if (existing) {
      docData.fileUrl     = existing.fileUrl;
      docData.fileName    = existing.fileName;
      docData.storagePath = existing.storagePath;
      docData.bucket      = existing.bucket;
      // Review (F2): changing the document's identity (docName/docKey) on an ALREADY-APPROVED
      // record must reset the approval — otherwise a clinician could self-approve by renaming an
      // approved doc into another required type. Re-review is required: status → "uploaded" (file
      // still present) and approvedBy/approvedAt are cleared. Rejections are left intact (a rename
      // must not silently clear a rejection).
      const renamed =
        (typeof body.docName !== "undefined" && String(body.docName) !== String(existing.docName || "")) ||
        (typeof body.docKey  !== "undefined" && String(body.docKey)  !== String(existing.docKey  || ""));
      if (renamed && existing.status === "approved") {
        docData.status     = existing.fileUrl ? "uploaded" : "missing";
        docData.approvedBy = null;
        docData.approvedAt = null;
      } else {
        // Preserve the existing status (which may be "approved" via the approve endpoint);
        // never accept an approval/rejection from the upsert body.
        docData.status     = existing.status || "missing";
      }
    } else {
      docData.status = "missing";
    }

    // A document that is now for something else is linked to the catalogue again when it is saved.
    const sameType = existing && docData.docName === existing.docName && docData.docKey === existing.docKey;
    docData.catalogueId = sameType ? existing.catalogueId : null;
    // A key that only repeats the old link does not outlive the old name.
    if (existing && docData.docName !== existing.docName && body.docKey === undefined && existing.docKey === existing.catalogueId) docData.docKey = "";

    let saved;
    if (existing) {
      saved = await ClinicianComplianceDoc.findByIdAndUpdate(existing._id, docData, { new: true });
    } else {
      saved = await ClinicianComplianceDoc.create(docData);
    }

    await logAudit(req, existing ? "UPDATE_CLINICIAN_COMPLIANCE_DOC" : "CREATE_CLINICIAN_COMPLIANCE_DOC", "ClinicianComplianceDoc", {
      resourceId: saved._id,
      detail: `${existing ? "Updated" : "Added"} compliance doc "${saved.docName}" for clinician ${id}${stored.file ? " (file uploaded)" : ""}`,
      before: safeJson(existing),
      after:  safeJson(saved),
    });

    await recalcCompliancePercentage(id); // CLN 04 — live % recalc on every upload
    res.json({ doc: complianceView(saved, (req as any).user) });
  } catch (err) {
    next(err);
  }
};

/** The reviewed part of a document or certificate, for the audit entry. */
export const reviewState = (r: any) => ({
  status: r.status, expiryDate: r.expiryDate, approvedBy: r.approvedBy, approvedAt: r.approvedAt,
  rejectedBy: r.rejectedBy, rejectedAt: r.rejectedAt, rejectReason: r.rejectReason,
});

/** What a decision changes on a document or certificate. */
export const decision = (req: Request, status: "approved" | "rejected") => {
  const by = userIdOf((req as any).user);
  const at = new Date().toISOString();
  return status === "approved"
    ? { ...NOT_REVIEWED, status, approvedBy: by, approvedAt: at }
    : { ...NOT_REVIEWED, status, rejectedBy: by, rejectedAt: at, rejectReason: req.body.reason };
};

/* ─── APPROVE / REJECT */
const reviewDoc = (status: "approved" | "rejected") => async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const existing = await documentOf(req, res);
    if (!existing) return;

    const updated: any = await ClinicianComplianceDoc.findByIdAndUpdate(existing._id, decision(req, status), { new: true });

    const approved = status === "approved";
    await logAudit(req, approved ? "APPROVE_CLINICIAN_COMPLIANCE_DOC" : "REJECT_CLINICIAN_COMPLIANCE_DOC", "ClinicianComplianceDoc", {
      resourceId: existing._id,
      clinician_id: id,
      detail: `${approved ? "Approved" : "Rejected"} "${existing.docName}" for clinician ${id}${approved ? "" : ` — reason: ${req.body.reason}`}`,
      before: reviewState(existing),
      after:  reviewState(updated),
    });

    await recalcCompliancePercentage(id); // CLN 04 — live % recalc on every decision
    res.json({ doc: complianceView(updated, (req as any).user) });
  } catch (err) {
    next(err);
  }
};
export const approveDoc = reviewDoc("approved");
export const rejectDoc  = reviewDoc("rejected");

/* ─── DELETE (super_admin only, section 10 pt15). Its certificates and their files go with it. */
export const deleteDoc = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const existing = await documentOf(req, res);
    if (!existing) return;
    const certificates = await ComplianceCertificate.find({ document: existing._id }).lean();

    await ClinicianComplianceDoc.findByIdAndDelete(existing._id);
    await logAudit(req, "DELETE_CLINICIAN_COMPLIANCE_DOC", "ClinicianComplianceDoc", {
      resourceId: existing._id,
      clinician_id: id,
      detail: `Deleted compliance doc "${existing.docName}" of clinician ${id}`,
      before: safeJson({ ...existing, certificates }),
      after:  null,
    });
    for (const record of [existing, ...certificates]) await removeStoredFile(record);

    await recalcCompliancePercentage(id);
    res.json({ message: "Document deleted" });
  } catch (err) {
    next(err);
  }
};

/** The record is gone already, so a file that cannot be removed is reported and does not fail the request. */
export async function removeStoredFile(record: any): Promise<void> {
  const stored = storedPathOf(record);
  if (!stored || await fileInUse(stored)) return; // another record still points at the same file
  try {
    await storageService.deleteFile(stored);
  } catch (err: any) {
    console.error("[compliance] a deleted document's file could not be removed:", err.message);
  }
}

/* ─── DIRECT-TO-BLOB CLIENT UPLOAD TOKEN ──────────────────────────────────
   POST /api/v1/compliance/clinicians/:id/documents/blob-upload-token

   Supports the large-file path (files above the ~4.5MB serverless body limit):
   the browser uploads straight to Vercel Blob, then records the returned URL
   via PATCH /clinicians/:id/documents/:docId (metadata-record path in upsertDoc).

   Only active when STORAGE_DRIVER=blob; otherwise returns 409 so the client
   falls back to the existing multipart (Multer) upload — local/dev unchanged.
   RBAC + own-record are enforced by the route middleware.
─────────────────────────────────────────────────────────────────────────── */
// Allowed content types for compliance uploads (aligned with detectFileSignature)
const BLOB_ALLOWED_CONTENT_TYPES = [
  "application/pdf",
  "image/png",
  "image/jpeg",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document", // docx
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",       // xlsx
  "text/csv",
  "text/plain",
];

export const blobUploadToken = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const driver = String(process.env.STORAGE_DRIVER || "local").toLowerCase();
    const blobMode = driver === "blob" || driver === "vercel-blob";
    // Object storage not enabled → tell the client to use the multipart path.
    if (!blobMode) {
      return res.status(409).json({ success: false, mode: "multipart", message: "Direct-to-blob upload is not enabled; use multipart upload." });
    }

    const id = toId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid clinician id" });

    const maxMb = Number(process.env.COMPLIANCE_MAX_FILE_MB || 25);
    const maxBytes = maxMb * 1024 * 1024;
    const body = req.body || {};

    // Real Vercel client-upload handshake → delegate to the SDK's handleUpload.
    if (typeof body.type === "string") {
      // @ts-ignore — optional dependency, present only when the blob driver is deployed
      const { handleUpload } = await import("@vercel/blob/client");
      const jsonResponse = await handleUpload({
        body,
        request: req as any,
        onBeforeGenerateToken: async () => ({
          allowedContentTypes: BLOB_ALLOWED_CONTENT_TYPES,
          maximumSizeInBytes: maxBytes,
          tokenPayload: JSON.stringify({ clinicianId: id, docId: req.params.docId || null }),
        }),
        onUploadCompleted: async () => { /* client records metadata via PATCH afterwards */ },
      });
      return res.json(jsonResponse);
    }

    // Lightweight precheck (client calls this before starting an upload): validate the
    // intended content type + size against the allowlist so bad uploads fail fast.
    const contentType = String(body.contentType || "").toLowerCase();
    if (contentType && !BLOB_ALLOWED_CONTENT_TYPES.includes(contentType)) {
      return res.status(400).json({ success: false, message: `Content type not allowed: ${contentType}` });
    }
    const size = Number(body.size || 0);
    if (size && size > maxBytes) {
      return res.status(400).json({ success: false, message: `File exceeds ${maxMb}MB limit` });
    }
    return res.json({ success: true, mode: "blob", allowedContentTypes: BLOB_ALLOWED_CONTENT_TYPES, maxBytes });
  } catch (err) {
    next(err);
  }
};

/* ─── GET COMPLIANCE GROUPS ───────────────────────────────────────────────
   GET /api/v1/compliance/clinicians/:id/groups
─────────────────────────────────────────────────────────────────────────── */
export const getClinicianComplianceGroups = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = toId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid clinician id" });

    const clinician = await Clinician.findById(id).lean();
    if (!clinician) return res.status(404).json({ message: "Clinician not found" });

    const assignedGroupIds = clinician.complianceGroups || [];

    if (assignedGroupIds.length === 0) {
      return res.json({
        groups:        [],
        totalGroups:   0,
        totalDocs:     0,
        totalUploaded: 0,
        totalMissing:  0,
      });
    }

    const groups = await DocumentGroup.find({
      _id:    { $in: assignedGroupIds },
      active: { $ne: false },
    })
      .populate({
        path:   "documents",
        select: "name mandatory expirable active defaultExpiryDays clinicianCanUpload visibleToClinician",
        match:  { active: { $ne: false } },
      })
      .lean();

    const existingDocs = await ClinicianComplianceDoc.find({ clinician: id }).lean();
    const canOpenFiles = COMPLIANCE_FILE_ROLES.includes(complianceRole((req as any).user));

    const docByDocId = new Map(existingDocs.map((d: any) => [String(d.docKey || ""), d]));
    const docByName  = new Map(existingDocs.map((d: any) => [String(d.docName || "").toLowerCase(), d]));

    // @ts-ignore
    const result = groups.map((group) => {
      const docs = (group.documents || [])
        .filter((doc: any) => doc && doc.active !== false)
        .map((doc: any) => {
          const existing =
            docByDocId.get(String(doc._id)) ||
            docByName.get(String(doc.name || "").toLowerCase()) ||
            null;

          // @ts-ignore
          const rawStatus  = existing?.status || "missing";
          const docExpired = existing ? isExpired(existing) : false;
          const status     = rawStatus === "approved" && docExpired ? "expired" : rawStatus;

          return {
            _id:                doc._id,
            name:               doc.name,
            mandatory:          doc.mandatory ?? true,
            expirable:          doc.expirable ?? false,
            clinicianCanUpload: doc.clinicianCanUpload ?? false,
            visibleToClinician: doc.visibleToClinician !== false,
            status,
            expiryDate:   (existing as any)?.expiryDate || null,
            ...(canOpenFiles && {
              fileName:     (existing as any)?.fileName     || null,
              uploadedAt:   (existing as any)?.uploadedAt   || null,
              rejectReason: (existing as any)?.rejectReason || null,
              hasFile:      Boolean((existing as any)?.fileUrl),
            }),
            // @ts-ignore
            docId:        existing?._id ? String(existing._id) : null,
          };
        });

      const total    = docs.length;
      const uploaded = docs.filter((d: any) => d.status === "approved" || d.status === "uploaded").length;
      const missing  = docs.filter((d: any) => d.status === "missing").length;

      return {
        _id:     group._id,
        name:    group.name,
        docs,
        summary: { total, uploaded, missing, remaining: total - uploaded },
      };
    });

    const totalDocs     = result.reduce((s: any, g: any) => s + g.summary.total,    0);
    const totalUploaded = result.reduce((s: any, g: any) => s + g.summary.uploaded,  0);
    const totalMissing  = result.reduce((s: any, g: any) => s + g.summary.missing,   0);

    res.json({
      groups:      result,
      totalGroups: result.length,
      totalDocs,
      totalUploaded,
      totalMissing,
    });
  } catch (err) {
    next(err);
  }
};

/* ─── ASSIGN COMPLIANCE GROUPS ────────────────────────────────────────────
   PUT /api/v1/compliance/clinicians/:id/groups
   Body: { groupIds: string[] }
   FIXED: string vs ObjectId mismatch — ab String comparison se validate hota hai
─────────────────────────────────────────────────────────────────────────── */
export const assignComplianceGroups = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = toId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid clinician id" });

    const { groupIds } = req.body;
    if (!Array.isArray(groupIds))
      return res.status(400).json({ message: "groupIds must be an array" });

    const clinician = await Clinician.findById(id).lean();
    if (!clinician) return res.status(404).json({ message: "Clinician not found" });

    const previousGroups = clinician.complianceGroups || [];

    //   FIX: normalize all incoming IDs to string first
    const normalizedIds = groupIds.map((gid: any) => String(gid));

    // Validate — fetch all groups and compare as strings (avoids ObjectId cast issues)
    if (normalizedIds.length > 0) {
      const allGroups  = await DocumentGroup.find({}).select("_id").lean();
      const validIdSet = new Set(allGroups.map((g: any) => String(g._id)));
      const invalid    = normalizedIds.filter((gid: any) => !validIdSet.has(gid));

      if (invalid.length > 0) {
        return res.status(400).json({
          message: `Invalid group IDs: ${invalid.join(", ")}`,
        });
      }
    }

    await Clinician.findByIdAndUpdate(id, { complianceGroups: normalizedIds });

    await logAudit(req, "ASSIGN_COMPLIANCE_GROUPS", "Clinician", {
      resourceId: id,
      detail:     `Assigned ${normalizedIds.length} compliance group(s) to clinician`,
      before:     { complianceGroups: previousGroups },
      after:      { complianceGroups: normalizedIds },
    });

    res.json({
      success:  true,
      message:  `${normalizedIds.length} compliance group(s) assigned`,
      groupIds: normalizedIds,
    });
  } catch (err) {
    next(err);
  }
};
