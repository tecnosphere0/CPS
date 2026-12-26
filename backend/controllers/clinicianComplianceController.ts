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
import {
  activeCatalogue, complianceOf, documentState, evaluateCompliance, isExpiring, isFor, recalcCompliancePercentage,
  remindersOf, requiredDocuments, statusOn, syncFromCertificates, ukDay,
} from "../lib/clinicianCompliance.js";
import { catalogueEntryFor, expiryDateFor, sendRejection, syncGphcExpiry } from "../lib/complianceReview.js";
import { normalizeId }           from "../lib/ids.js";
import { uploadBufferToStorage, storageService } from "../services/storageService.js";
import { complianceRole, complianceView, isComplianceManager, userIdOf } from "../lib/complianceAccess.js";
import { COMPLIANCE_FOLDER, fileInUse, fileUrlRefusal, storedPathOf } from "../lib/complianceFiles.js";
import ComplianceCertificate from "../models/ComplianceCertificate.js";
import ComplianceDocument from "../models/ComplianceDocument.js";
import { COMPLIANCE_MAX_FILE_MB } from "../config/clinicianConfig.js";
import { COMPLIANCE_MAX_FILE_BYTES, COMPLIANCE_MIME_TYPES, complianceFileRefusal } from "../middleware/upload.js";

/* ─── helpers */
const safeJson = (v: any) => JSON.parse(JSON.stringify(v ?? null));
const toId = (v: any) => normalizeId(v);

/** Every catalogue entry, also the inactive ones: a document can still be linked to one. */
export const wholeCatalogue = (): Promise<any[]> => (ComplianceDocument as any).find({}).lean();
export const entryOf = (record: any, catalogue: any[]): any =>
  catalogue.find((e) => String(e._id) === String(record?.catalogueId ?? "")) ?? null;

/** A document or certificate as this user may see it, with the status it has today. */
export const present = (record: any, entry: any, user: any) =>
  complianceView({ ...safeJson(record), status: statusOn(record), expiring: isExpiring(record, entry?.category) }, user);

/** One line of a checklist: a catalogue entry with the state of the clinician's document for it. */
function documentRow(entry: any, docs: any[], user: any) {
  const { current, status, expiring, renewal } = documentState(entry, docs);
  const view = current && complianceView(current, user);
  const later = renewal && complianceView(renewal, user);
  return {
    _id: entry._id, name: entry.name, category: entry.category,
    mandatory: entry.mandatory ?? true, preStartRequired: entry.preStartRequired ?? false,
    expirable: entry.expirable ?? null, dateRequired: "refused" in expiryDateFor(entry, null), clinicianCanUpload: entry.clinicianCanUpload ?? false,
    visibleToClinician: entry.visibleToClinician !== false,
    status, expiring, expiryDate: current?.expiryDate ?? null, docId: current?._id ?? null,
    renewal: later && { docId: later._id, status: later.status, expiryDate: later.expiryDate, fileName: later.fileName, hasFile: later.hasFile, rejectReason: later.rejectReason },
    // Only for those who may open the file.
    ...(view && "hasFile" in view && {
      hasFile: view.hasFile, fileName: view.fileName || null, uploadedAt: view.uploadedAt || null, rejectReason: view.rejectReason || null,
      noFileOnRecord: view.noFileOnRecord,
    }),
  };
}

/** Checks and stores the content of an upload; answers with the file fields of the record, or why it is refused. */
export async function storeFileContent(buffer: Buffer, fileName: string, contentType: string): Promise<{ file: any } | { refused: string }> {
  const refused = complianceFileRefusal(buffer, fileName);
  if (refused) return { refused };
  try {
    const stored = await uploadBufferToStorage({ buffer, contentType, fileName, subfolder: COMPLIANCE_FOLDER });
    return { file: { fileUrl: stored.publicUrl, fileName, storagePath: stored.path, bucket: stored.bucket, uploadedAt: new Date().toISOString() } };
  } catch (err: any) {
    if (err?.name === "FileValidationError") return { refused: err.message };
    throw err;
  }
}

/** The file fields of a record whose file the browser sent straight to the object store. */
export const recordedFile = (fileUrl: string, fileName: string) =>
  ({ fileUrl, fileName: fileName.trim() || "document", storagePath: fileUrl, bucket: "blob", uploadedAt: new Date().toISOString() });

/** The stored file for an upload, or the refusal to answer with. Shared by documents and certificates. */
export async function storeComplianceFile(req: Request, clinicianId: string): Promise<{ file: any } | { refused: string }> {
  const file = (req as any).file;
  if (file?.buffer) return storeFileContent(file.buffer, file.originalname, file.mimetype);
  // Direct-to-Blob: the browser sent the file straight to the object store and records its address here.
  const fileUrl = String(req.body.fileUrl || "").trim();
  if (!fileUrl) return { file: null };
  const refused = await fileUrlRefusal(fileUrl, clinicianId, complianceRole((req as any).user) === "clinician");
  return refused ? { refused } : { file: recordedFile(fileUrl, String(req.body.fileName || "")) };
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
    const user = (req as any).user;
    const { clinicianType } = res.locals.clinician;
    const [docs, all] = await Promise.all([ClinicianComplianceDoc.find({ clinician: String(req.params.id) }).lean() as Promise<any[]>, wholeCatalogue()]);
    docs.sort((a, b) => String(a.docName || "").localeCompare(String(b.docName || "")));
    const catalogue = all.filter((e) => e.active).sort((a, b) => a.displayOrder - b.displayOrder || a.name.localeCompare(b.name));
    const views = docs.map((d) => present(d, entryOf(d, all), user));

    res.json({
      docs:         views,
      checklist:    requiredDocuments(catalogue, clinicianType).map((entry) => documentRow(entry, docs, user)),
      percentage:   evaluateCompliance(clinicianType, docs, catalogue).percentage,
      reminders:    remindersOf(catalogue, docs),
      total:        docs.length,
      expiringSoon: views.filter((d) => d.expiring).length,
    });
  } catch (err) {
    next(err);
  }
};

/* ─── PERCENTAGE (CMP 05) */
export const getPercentage = async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(await complianceOf(res.locals.clinician));
  } catch (err) {
    next(err);
  }
};

/* ─── UPSERT (with optional file upload)
   Review #1 (AUTH 14): the status is never taken from the request, so nobody can approve or reject
   here. A clinician sets the file, its expiry date, docName, docKey and notes; `mandatory` from a
   clinician is ignored. What changes in an approved document is reviewed again. */
export const upsertDoc = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id    = String(req.params.id);
    const docId = req.params.docId;
    const body  = req.body;
    const user  = (req as any).user;
    const isClinician = !isComplianceManager(user);
    const hasNewFile = Boolean((req as any).file?.buffer || body.fileUrl);

    let existing: any = null;
    if (docId !== "new") {
      existing = await ClinicianComplianceDoc.findById(docId).lean();
      if (existing && String(existing.clinician) !== id) {
        return res.status(403).json({ message: "Doc does not belong to this clinician" });
      }
    }

    // What the document is for: the catalogue entry it was linked to, unless the request names something else.
    const catalogue = await wholeCatalogue();
    const asked = { docName: body.docName ?? existing?.docName ?? "", docKey: body.docKey ?? existing?.docKey ?? "" };
    const named = !existing || asked.docName !== existing.docName || asked.docKey !== existing.docKey;
    // A key that only repeats the old link does not outlive the old name.
    if (named && existing && body.docKey === undefined && existing.docKey === existing.catalogueId) asked.docKey = "";
    const entry = (!named && entryOf(existing, catalogue)) || catalogueEntryFor(catalogue, asked);
    const sameDocument = existing && (entry
      ? String(existing.catalogueId) === String(entry._id)
      : asked.docName === existing.docName && asked.docKey === existing.docKey);

    // A new file for a document that is approved or expired is a renewal: a record of its own, so that the
    // earlier one keeps counting until it expires and is kept afterwards (section 10 pt15).
    if (hasNewFile && existing && ["approved", "expired"].includes(existing.status) && !existing.noFileOnRecord) {
      const own = entry ? await ClinicianComplianceDoc.find({ clinician: id }).lean() : [];
      existing = entry && sameDocument ? documentState(entry, own).renewal : null;
    }

    const date = expiryDateFor(entry, body.expiryDate !== undefined ? body.expiryDate : existing?.expiryDate ?? null);
    if (hasNewFile && isClinician && "refused" in date) return res.status(400).json({ message: date.refused });
    const expiryDate = "refused" in date ? null : date.expiryDate;

    const stored = await storeComplianceFile(req, id);
    if ("refused" in stored) return res.status(400).json({ message: stored.refused });

    const docData: any = {
      clinician:   id,
      catalogueId: entry?._id ?? null,
      // The name of the entry, so that a document is never shown as one thing and counted as another.
      docName:     entry?.name ?? asked.docName,
      docKey:      asked.docKey || entry?._id || "",
      notes:       body.notes ?? existing?.notes ?? "",
      mandatory:   !isClinician && body.mandatory !== undefined ? String(body.mandatory) === "true" : existing?.mandatory ?? true,
      expiryDate,
      uploadedBy:  stored.file || !existing ? userIdOf(user) : existing.uploadedBy,
      status:      existing?.status || "missing",
    };

    if (stored.file) {
      Object.assign(docData, stored.file, NOT_REVIEWED, { status: "uploaded" });
    } else if (existing) {
      const reviewAgain = { ...NOT_REVIEWED, status: existing.fileUrl || existing.noFileOnRecord ? "uploaded" : "missing" };
      const dateChanged = expiryDate !== (existing.expiryDate ?? null);
      const decided = ["approved", "expired"].includes(existing.status);
      // Review (F2): an approval was for that document and that date. A rejection stays as it is.
      if (decided && (!sameDocument || (dateChanged && isClinician))) {
        Object.assign(docData, reviewAgain);
      } else if (existing.status === "expired" && dateChanged && !(expiryDate && expiryDate < ukDay())) {
        // A reviewer corrected the date: what was approved is valid again.
        if (existing.approvedAt) docData.status = "approved"; else Object.assign(docData, reviewAgain);
      }
    }

    let saved: any = existing
      ? await ClinicianComplianceDoc.findByIdAndUpdate(existing._id, docData, { new: true })
      : await ClinicianComplianceDoc.create(docData);
    // With certificates, the status and date are those of the certificates (CMP 04).
    if (existing && await ComplianceCertificate.findOne({ document: saved._id }).lean()) saved = await syncFromCertificates(saved._id);

    await logAudit(req, existing ? "UPDATE_CLINICIAN_COMPLIANCE_DOC" : "CREATE_CLINICIAN_COMPLIANCE_DOC", "ClinicianComplianceDoc", {
      resourceId: saved._id,
      detail: `${existing ? "Updated" : "Added"} compliance doc "${saved.docName}" for clinician ${id}${stored.file ? " (file uploaded)" : ""}`,
      before: safeJson(existing),
      after:  safeJson(saved),
    });

    if (saved.status === "approved") await syncGphcExpiry(req, id, entry);
    await recalcCompliancePercentage(id); // CLN 04 — live % recalc on every upload
    res.json({ doc: present(saved, entry, user) });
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

/* ─── APPROVE / REJECT (CMP 02). On approval the reviewer confirms the expiry date or corrects it. */
const reviewDoc = (status: "approved" | "rejected") => async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    const existing = await documentOf(req, res);
    if (!existing) return;
    const approved = status === "approved";
    if (existing.status === "missing") return res.status(409).json({ message: "Nothing has been uploaded for this document yet" });
    if (await ComplianceCertificate.findOne({ document: existing._id }).lean()) {
      return res.status(409).json({ message: `Review the certificates of "${existing.docName}": it is valid when all of them are` });
    }

    const entry = entryOf(existing, await wholeCatalogue());
    const date = expiryDateFor(entry, req.body.expiryDate !== undefined ? req.body.expiryDate : existing.expiryDate);
    if (approved && "refused" in date) return res.status(400).json({ message: date.refused });

    const updated: any = await ClinicianComplianceDoc.findByIdAndUpdate(existing._id, {
      ...decision(req, status), ...(approved && "expiryDate" in date && { expiryDate: date.expiryDate }),
    }, { new: true });

    await logAudit(req, approved ? "APPROVE_CLINICIAN_COMPLIANCE_DOC" : "REJECT_CLINICIAN_COMPLIANCE_DOC", "ClinicianComplianceDoc", {
      resourceId: existing._id,
      clinician_id: id,
      detail: `${approved ? "Approved" : "Rejected"} "${existing.docName}" for clinician ${id}${approved ? "" : ` — reason: ${req.body.reason}`}`,
      before: reviewState(existing),
      after:  reviewState(updated),
    });

    if (approved) await syncGphcExpiry(req, id, entry);
    await recalcCompliancePercentage(id); // CLN 04 — live % recalc on every decision
    res.json({
      doc: present(updated, entry, (req as any).user),
      ...(!approved && { emailSent: await sendRejection(res.locals.clinician, existing.docName, req.body.reason) }),
    });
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

    const body = req.body || {};

    // Real Vercel client-upload handshake → delegate to the SDK's handleUpload.
    if (typeof body.type === "string") {
      // @ts-ignore — optional dependency, present only when the blob driver is deployed
      const { handleUpload } = await import("@vercel/blob/client");
      const jsonResponse = await handleUpload({
        body,
        request: req as any,
        onBeforeGenerateToken: async () => ({
          allowedContentTypes: COMPLIANCE_MIME_TYPES,
          maximumSizeInBytes: COMPLIANCE_MAX_FILE_BYTES,
          tokenPayload: JSON.stringify({ clinicianId: id, docId: req.params.docId || null }),
        }),
        onUploadCompleted: async () => { /* client records metadata via PATCH afterwards */ },
      });
      return res.json(jsonResponse);
    }

    // Lightweight precheck (client calls this before starting an upload): validate the
    // intended content type + size against the allowlist so bad uploads fail fast.
    const contentType = String(body.contentType || "").toLowerCase();
    if (contentType && !COMPLIANCE_MIME_TYPES.includes(contentType)) {
      return res.status(400).json({ success: false, message: `Content type not allowed: ${contentType}` });
    }
    const size = Number(body.size || 0);
    if (size && size > COMPLIANCE_MAX_FILE_BYTES) {
      return res.status(400).json({ success: false, message: `File exceeds ${COMPLIANCE_MAX_FILE_MB}MB limit` });
    }
    return res.json({ success: true, mode: "blob", allowedContentTypes: COMPLIANCE_MIME_TYPES, maxBytes: COMPLIANCE_MAX_FILE_BYTES });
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
        select: "name aliases category mandatory preStartRequired expirable active clinicianCanUpload visibleToClinician",
        match:  { active: { $ne: false } },
      })
      .lean();

    const existingDocs = await ClinicianComplianceDoc.find({ clinician: id }).lean();

    // @ts-ignore
    const result = groups.map((group) => {
      const docs = (group.documents || [])
        .filter((doc: any) => doc && doc.active !== false)
        .map((doc: any) => documentRow(doc, existingDocs, (req as any).user));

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
