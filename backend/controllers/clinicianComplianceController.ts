/**
 * controllers/clinicianComplianceController.ts — Module 3
 *
 * Per-clinician compliance documents (DBS, indemnity, GPhC, ID, RTW, etc.)
 *
 * UPDATED:
 *   + getClinicianComplianceGroups — GET /:id/compliance-groups
 *   + assignComplianceGroups       — PUT /:id/compliance-groups (FIXED: string ID mismatch)
 *
 * Endpoints (mounted under /api/clinicians):
 *   GET    /:id/compliance                       → list docs + progress
 *   PATCH  /:id/compliance/:docId                → upsert (with optional file upload)
 *   POST   /:id/compliance/:docId/approve        → admin approves
 *   POST   /:id/compliance/:docId/reject         → admin rejects with reason
 *   GET    /:id/compliance-groups                → groups with doc status
 *   PUT    /:id/compliance-groups                → assign groups
 */

import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import ClinicianComplianceDoc    from "../models/ClinicianComplianceDoc.js";
import Clinician                 from "../models/Clinician.js";
import DocumentGroup             from "../models/DocumentGroup.js";
import { logAudit }              from "../middleware/auditLogger.js";
import { recalcCompliancePercentage } from "../lib/clinicianCompliance.js";
import { normalizeId }           from "../lib/ids.js";
import { assertClinicianAccess } from "../lib/clinicianAccess.js";
import { uploadBufferToStorage, isInternallyStoredUrl } from "../services/storageService.js";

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

const calcProgress = (docs: any[]) => {
  const mandatory = docs.filter((d) => d.mandatory !== false);
  if (mandatory.length === 0) return 100;
  const ok = mandatory.filter((d) => d.status === "approved" && !isExpired(d)).length;
  return Math.round((ok / mandatory.length) * 100);
};

/* ─── LIST */
export const getCompliance = async (req: Request, res: Response, next: NextFunction) => {
  try {
    // @ts-ignore
    const id = await assertClinicianAccess(req, req.params.id);

    const clinician = await Clinician.findById(id).lean();
    if (!clinician) return res.status(404).json({ message: "Clinician not found" });

    const rows = await ClinicianComplianceDoc.find({ clinician: id }).lean();
    const docs = rows.map(computeStatusForRead);

    // @ts-ignore
    docs.sort((a, b) => String(a.docName || "").localeCompare(String(b.docName || "")));

    res.json({
      docs,
      progress:     calcProgress(docs),
      progressPct:  calcProgress(docs),
      total:        docs.length,
      // @ts-ignore
      expiringSoon: docs.filter((d) => {
        if (!d.expiryDate) return false;
        const ms = new Date(d.expiryDate).getTime() - Date.now();
        return ms > 0 && ms < 30 * 24 * 60 * 60 * 1000;
      }).length,
    });
  } catch (err) {
    next(err);
  }
};

/* ─── UPSERT (with optional file upload)
   Review #1 (AUTH 14) — a clinician may upload ONLY their own file + docName/docKey.
   Client-supplied status / mandatory / expiryDate / uploadedBy are IGNORED for the
   (non-authorizing) clinician role; the status is forced to "uploaded" and uploadedBy
   to self. No caller (any role) may set "approved"/"rejected" here — approval/rejection
   is ONLY via the approve/reject endpoints (management). Body is Zod-validated. */
const upsertBodySchema = z
  .object({
    docName:    z.string().trim().max(200).optional(),
    docKey:     z.string().trim().max(200).optional(),
    notes:      z.string().max(2000).optional(),
    mandatory:  z.union([z.boolean(), z.enum(["true", "false"])]).optional(),
    expiryDate: z.union([z.string(), z.null()]).optional(),
    uploadedBy: z.string().max(200).optional(),
    status:     z.string().max(40).optional(),
    fileUrl:    z.string().max(2048).optional(),
    fileName:   z.string().max(400).optional(),
  })
  .passthrough();

export const upsertDoc = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id    = toId(req.params.id);
    const docId = req.params.docId;
    if (!id) return res.status(400).json({ message: "Invalid clinician id" });

    // Strict ownership check for clinician role (AUTH 14)
    await assertClinicianAccess(req as any, id);

    const parsed = upsertBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ message: "Invalid compliance document payload", errors: parsed.error.flatten() });
    }

    const role = String((req as any).user?.role || "");
    const isClinician = role === "clinician";          // the only non-authorizing role on this route
    const selfUploader = String((req as any).user?._id || (req as any).user?.id || "clinician");

    const clinician = await Clinician.findById(id).lean();
    if (!clinician) return res.status(404).json({ message: "Clinician not found" });

    let existing: any = null;
    if (docId && docId !== "new") {
      existing = await ClinicianComplianceDoc.findById(docId).lean();
      if (existing && String(existing.clinician) !== String(id)) {
        return res.status(403).json({ message: "Doc does not belong to this clinician" });
      }
    }

    // Optional file upload (multer.single("file"))
    let fileMeta: any = null;
    const reqWithFile = req as any;
    if (reqWithFile.file?.buffer) {
      try {
        fileMeta = await uploadBufferToStorage({
          buffer:      reqWithFile.file.buffer,
          contentType: reqWithFile.file.mimetype,
          fileName:    reqWithFile.file.originalname,
        });
      } catch (uploadErr: any) {
        return res.status(500).json({
          message: "File upload failed",
          error:   uploadErr.message,
        });
      }
    }

    const body = { ...req.body };

    // Direct-to-Blob metadata-record path (CLN 04 large-file flow): the client uploaded the file
    // straight to object storage (above the ~4.5MB serverless body limit) and now records the
    // returned URL here. Review (F3): only accept a fileUrl that points at a file WE stored
    // (the object-store host under the blob driver, or our own /uploads mount) — an arbitrary
    // external URL is rejected, so a document reference can never point off our storage. The
    // local/dev multipart path is unchanged (body.fileUrl is never sent there).
    let blobMeta: { fileUrl: string; fileName: string } | null = null;
    if (!fileMeta && typeof body.fileUrl === "string" && body.fileUrl.trim()) {
      const candidate = body.fileUrl.trim();
      if (!isInternallyStoredUrl(candidate)) {
        return res.status(400).json({ message: "fileUrl must reference an internally-stored file" });
      }
      blobMeta = { fileUrl: candidate, fileName: String(body.fileName || "").trim() || "document" };
    }

    // Review #1: a clinician may set only docName/docKey/notes on their own doc; the
    // management-only attributes (mandatory, expiryDate, uploadedBy) are IGNORED from a
    // clinician and taken from the existing record instead. body.status is NEVER honoured
    // for ANY role (status is derived below), so a clinician cannot self-approve.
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
      uploadedBy: isClinician
        ? selfUploader
        : (body.uploadedBy ?? existing?.uploadedBy ?? selfUploader),
    };

    if (fileMeta) {
      docData.fileUrl     = fileMeta.publicUrl;
      docData.fileName    = reqWithFile.file.originalname;
      docData.storagePath = fileMeta.path;
      docData.bucket      = fileMeta.bucket;
      docData.uploadedAt  = new Date().toISOString();
      docData.status      = "uploaded";
    } else if (blobMeta) {
      // File already stored directly in object storage (direct-to-blob client upload)
      docData.fileUrl     = blobMeta.fileUrl;
      docData.fileName    = blobMeta.fileName;
      docData.storagePath = blobMeta.fileUrl; // for blob, the public URL is the key
      docData.bucket      = "blob";
      docData.uploadedAt  = new Date().toISOString();
      docData.status      = "uploaded";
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
      detail: `${existing ? "Updated" : "Added"} compliance doc "${saved.docName}" for clinician ${id}${fileMeta ? " (file uploaded)" : ""}`,
      before: safeJson(existing),
      after:  safeJson(saved),
    });

    await recalcCompliancePercentage(id); // CLN 04 — live % recalc on every upload
    res.json({ doc: saved });
  } catch (err) {
    next(err);
  }
};

/* ─── APPROVE */
export const approveDoc = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id    = toId(req.params.id);
    const docId = toId(req.params.docId);
    if (!id || !docId) return res.status(400).json({ message: "Invalid id" });

    const existing = await ClinicianComplianceDoc.findById(docId).lean();
    if (!existing) return res.status(404).json({ message: "Doc not found" });
    if (String(existing.clinician) !== String(id))
      return res.status(403).json({ message: "Doc does not belong to this clinician" });

    const reqUser = (req as any).user;
    const updated = await ClinicianComplianceDoc.findByIdAndUpdate(
      docId,
      {
        status:       "approved",
        approvedBy:   reqUser?._id || null,
        approvedAt:   new Date().toISOString(),
        rejectedBy:   null,
        rejectedAt:   null,
        rejectReason: "",
      },
      { new: true }
    );

    await logAudit(req, "APPROVE_CLINICIAN_COMPLIANCE_DOC", "ClinicianComplianceDoc", {
      resourceId: docId,
      detail: `Approved "${existing.docName}" for clinician ${id}`,
      before: { status: existing.status },
      after:  { status: "approved" },
    });

    await recalcCompliancePercentage(id); // CLN 04 — live % recalc on approve
    res.json({ doc: updated });
  } catch (err) {
    next(err);
  }
};

/* ─── REJECT */
export const rejectDoc = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id    = toId(req.params.id);
    const docId = toId(req.params.docId);
    if (!id || !docId) return res.status(400).json({ message: "Invalid id" });

    const existing = await ClinicianComplianceDoc.findById(docId).lean();
    if (!existing) return res.status(404).json({ message: "Doc not found" });
    if (String(existing.clinician) !== String(id))
      return res.status(403).json({ message: "Doc does not belong to this clinician" });

    const reason = String(req.body?.reason || "").trim();

    const reqUser = (req as any).user;
    const updated = await ClinicianComplianceDoc.findByIdAndUpdate(
      docId,
      {
        status:       "rejected",
        rejectedBy:   reqUser?._id || null,
        rejectedAt:   new Date().toISOString(),
        rejectReason: reason,
        approvedBy:   null,
        approvedAt:   null,
      },
      { new: true }
    );

    await logAudit(req, "REJECT_CLINICIAN_COMPLIANCE_DOC", "ClinicianComplianceDoc", {
      resourceId: docId,
      detail: `Rejected "${existing.docName}" for clinician ${id}${reason ? ` — reason: ${reason}` : ""}`,
      before: { status: existing.status },
      after:  { status: "rejected", rejectReason: reason },
    });

    await recalcCompliancePercentage(id); // CLN 04 — live % recalc on reject
    res.json({ doc: updated });
  } catch (err) {
    next(err);
  }
};

/* ─── DIRECT-TO-BLOB CLIENT UPLOAD TOKEN ──────────────────────────────────
   POST /api/clinicians/:id/compliance/blob-upload-token

   Supports the large-file path (files above the ~4.5MB serverless body limit):
   the browser uploads straight to Vercel Blob, then records the returned URL
   via PATCH /:id/compliance/:docId (metadata-record path in upsertDoc).

   Only active when STORAGE_DRIVER=blob; otherwise returns 409 so the client
   falls back to the existing multipart (Multer) upload — local/dev unchanged.
   RBAC + own-record are enforced by the route middleware (verifyToken +
   allowRoles + requireClinicianSelf).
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
   GET /api/clinicians/:id/compliance-groups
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
            // @ts-ignore
            fileUrl:      existing?.fileUrl      || null,
            // @ts-ignore
            fileName:     existing?.fileName     || null,
            // @ts-ignore
            uploadedAt:   existing?.uploadedAt   || null,
            // @ts-ignore
            expiryDate:   existing?.expiryDate   || null,
            // @ts-ignore
            rejectReason: existing?.rejectReason || null,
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
   PUT /api/clinicians/:id/compliance-groups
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
