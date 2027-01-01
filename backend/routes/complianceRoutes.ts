/**
 * routes/complianceRoutes.ts: clinicians' compliance documents (Module 06).
 *
 * Mounted at /api/v1/compliance, next to the catalogue and the document groups (complianceDocRoutes.ts).
 * The order in every route is: session, role, input (Zod), the record this user may touch, handler.
 */
import { Router } from "express";
import { z } from "zod";
import { verifyToken } from "../middleware/auth.js";
import { allowRoles } from "../middleware/roleCheck.js";
import { uploadComplianceFile, uploadComplianceFiles } from "../middleware/upload.js";
import {
  validateBody, validateParams, validateQuery, approveComplianceDocSchema, rejectComplianceDocSchema, assignComplianceGroupsSchema, bulkComplianceSchema,
  uuidParam, clinicianDocumentSchema, addCertificateSchema, updateCertificateSchema, blobUploadTokenSchema, fileLinkSchema, complianceListQuerySchema, complianceExportQuerySchema,
} from "../lib/validation.js";
import {
  requireComplianceRecord, COMPLIANCE_MANAGERS, COMPLIANCE_STAFF, COMPLIANCE_RECORD_ROLES, COMPLIANCE_FILE_ROLES,
} from "../lib/complianceAccess.js";
import {
  getCompliance, getPercentage, upsertDoc, approveDoc, rejectDoc, deleteDoc, blobUploadToken,
  getClinicianComplianceGroups, assignComplianceGroups,
} from "../controllers/clinicianComplianceController.js";
import {
  listCertificates, addCertificate, updateCertificate, approveCertificate, rejectCertificate, deleteCertificate,
} from "../controllers/complianceCertificateController.js";
import { getPreStartChecklist } from "../controllers/clinicianComplianceExtra.js";
import { bulkUploadCompliance, previewBulkUpload } from "../controllers/complianceBulkController.js";
import { createFileLink, openFile } from "../controllers/complianceFileController.js";
import {
  listClinicianCompliance, listExpiryBands, listFilterOptions, listReviewQueue, getComplianceReport, exportComplianceReport, complianceChaseList,
} from "../controllers/complianceReportController.js";

const router = Router();

const staff       = [verifyToken, allowRoles(...COMPLIANCE_STAFF)];
const managers    = [verifyToken, allowRoles(...COMPLIANCE_MANAGERS)];
const superAdmin  = [verifyToken, allowRoles("super_admin")];
const readers     = [verifyToken, allowRoles(...COMPLIANCE_RECORD_ROLES)];
const fileRoles   = [verifyToken, allowRoles(...COMPLIANCE_FILE_ROLES)];

const clinicianParams   = validateParams(z.object({ id: uuidParam }));
const documentParams    = validateParams(z.object({ id: uuidParam, docId: uuidParam }));
const certificateParams = validateParams(z.object({ id: uuidParam, docId: uuidParam, certificateId: uuidParam }));
const uploadParams      = validateParams(z.object({ id: uuidParam, docId: z.union([z.literal("new"), uuidParam]) }));

/**
 * @openapi
 * /api/v1/compliance/clinicians:
 *   get:
 *     summary: Compliance percentage of each active clinician
 *     description: >
 *       An ops_manager gets their own staff only. With `document`: those who must hold it, with its status and expiry
 *       date. The same filters work on the expiry view, the report, the review queue and the chase list.
 *     tags: [Compliance]
 *     parameters:
 *       - { in: query, name: opsManager, schema: { type: string, format: uuid } }
 *       - { in: query, name: client, description: The id of a PCN, schema: { type: string } }
 *       - { in: query, name: clinicianType, schema: { type: string } }
 *       - { in: query, name: document, description: The id of a catalogue entry, schema: { type: string, format: uuid } }
 *       - { in: query, name: search, schema: { type: string } }
 *     responses:
 *       200: { description: "{ clinicians, total }" }
 *       403: { description: Role not allowed }
 * /api/v1/compliance/filters:
 *   get:
 *     summary: What the filters can be set to, from the clinicians this user may see
 *     tags: [Compliance]
 *     responses:
 *       200: { description: "{ opsManagers, clients, clinicianTypes, documents }" }
 * /api/v1/compliance/expiry:
 *   get:
 *     summary: The documents that have expired or expire within 30 days, in the bands expired, up to 7, 8 to 14 and 15 to 30 days
 *     tags: [Compliance]
 *     responses:
 *       200: { description: "{ bands: [{ key, documents }] }" }
 *       403: { description: Role not allowed }
 * /api/v1/compliance/report/export:
 *   get:
 *     summary: The report as a file
 *     tags: [Compliance]
 *     parameters:
 *       - { in: query, name: format, required: true, schema: { type: string, enum: [csv, pdf] } }
 *     responses:
 *       200: { description: The file }
 *       403: { description: super_admin and compliance_training only }
 * /api/v1/compliance/review-queue:
 *   get:
 *     summary: The uploads that wait for a decision, the longest wait first
 *     tags: [Compliance]
 *     responses:
 *       200: { description: "{ documents, total }" }
 *       403: { description: super_admin and compliance_training only }
 * /api/v1/compliance/report:
 *   get:
 *     summary: Fully compliant clinicians, the others with each shortfall, and the overall percentage
 *     tags: [Compliance]
 *     responses:
 *       200: { description: The report }
 *       403: { description: super_admin and compliance_training only }
 * /api/v1/compliance/chase-list:
 *   get:
 *     summary: Imported documents that count but have no file on record
 *     tags: [Compliance]
 *     parameters:
 *       - { in: query, name: opsManager, schema: { type: string, format: uuid } }
 *       - { in: query, name: client, description: The id of a PCN, schema: { type: string } }
 *       - { in: query, name: clinicianType, schema: { type: string } }
 *       - { in: query, name: document, description: The id of a catalogue entry, schema: { type: string, format: uuid } }
 *       - { in: query, name: search, schema: { type: string } }
 *     responses:
 *       200: { description: "{ documents, total }" }
 *       403: { description: super_admin and compliance_training only }
 * /api/v1/compliance/bulk-upload/preview:
 *   post:
 *     summary: Check the rows of a bulk upload without saving anything
 *     tags: [Compliance]
 *     responses:
 *       200: { description: "{ ready, rows }: per row the problem, if any, and what saving it does" }
 *       403: { description: super_admin and compliance_training only }
 * /api/v1/compliance/bulk-upload:
 *   post:
 *     summary: Save many files as approved documents, all or none, with one audit entry
 *     description: >
 *       multipart/form-data. `documents` is a JSON list with clinicianId, catalogueId, expiryDate, fileName and, for
 *       training, certificateName. The i-th entry of `files` is the file of the i-th document.
 *     tags: [Compliance]
 *     responses:
 *       201: { description: "{ saved, clinicians, documents }" }
 *       400: { description: Nothing was saved; `rows` says what to correct }
 *       403: { description: super_admin and compliance_training only }
 *       413: { description: The files together are too large }
 */
router.get("/clinicians", ...staff, validateQuery(complianceListQuerySchema), listClinicianCompliance);
router.get("/filters", ...staff, listFilterOptions);
router.get("/expiry", ...staff, validateQuery(complianceListQuerySchema), listExpiryBands);
router.get("/report", ...managers, validateQuery(complianceListQuerySchema), getComplianceReport);
router.get("/report/export", ...managers, validateQuery(complianceExportQuerySchema), exportComplianceReport);
router.get("/review-queue", ...managers, validateQuery(complianceListQuerySchema), listReviewQueue);
router.get("/chase-list", ...managers, validateQuery(complianceListQuerySchema), complianceChaseList);
router.post("/bulk-upload/preview", ...managers, validateBody(bulkComplianceSchema), previewBulkUpload);
router.post("/bulk-upload", ...managers, uploadComplianceFiles, validateBody(bulkComplianceSchema), bulkUploadCompliance);

/**
 * @openapi
 * /api/v1/compliance/clinicians/{id}/documents:
 *   get:
 *     summary: A clinician's documents
 *     description: >
 *       ops_manager (own staff), workforce and director get status and expiry date only. The stored
 *       location of a file is never returned; `hasFile` tells the roles that may open it.
 *     tags: [Compliance]
 *     responses:
 *       200: { description: "{ docs, checklist, percentage, total, expiringSoon }; `checklist` has one row per required document" }
 *       403: { description: Role or record not allowed }
 * /api/v1/compliance/clinicians/{id}/documents/{docId}:
 *   patch:
 *     summary: Upload or change a document (docId "new" adds one)
 *     tags: [Compliance]
 *     responses:
 *       200: { description: "{ doc }" }
 *   delete:
 *     summary: Delete a document (super_admin only)
 *     tags: [Compliance]
 *     responses:
 *       200: { description: Deleted }
 * /api/v1/compliance/clinicians/{id}/documents/{docId}/approve:
 *   post:
 *     summary: Approve a document (super_admin, compliance_training)
 *     description: "`expiryDate` corrects the date that was entered at upload; without it that date is confirmed."
 *     tags: [Compliance]
 *     responses:
 *       200: { description: "{ doc }" }
 * /api/v1/compliance/clinicians/{id}/documents/{docId}/reject:
 *   post:
 *     summary: Reject a document with a reason, which is emailed to the clinician (super_admin, compliance_training)
 *     tags: [Compliance]
 *     responses:
 *       200: { description: "{ doc }" }
 */
router.get("/clinicians/:id/documents", ...readers, clinicianParams, requireComplianceRecord, getCompliance);
router.post("/clinicians/:id/documents/blob-upload-token", ...fileRoles, clinicianParams, validateBody(blobUploadTokenSchema), requireComplianceRecord, blobUploadToken);
router.patch("/clinicians/:id/documents/:docId", ...fileRoles, uploadParams, uploadComplianceFile, validateBody(clinicianDocumentSchema), requireComplianceRecord, upsertDoc);
router.delete("/clinicians/:id/documents/:docId", ...superAdmin, documentParams, requireComplianceRecord, deleteDoc);
router.post("/clinicians/:id/documents/:docId/approve", ...managers, documentParams, validateBody(approveComplianceDocSchema), requireComplianceRecord, approveDoc);
router.post("/clinicians/:id/documents/:docId/reject", ...managers, documentParams, validateBody(rejectComplianceDocSchema), requireComplianceRecord, rejectDoc);

/**
 * @openapi
 * /api/v1/compliance/clinicians/{id}/documents/{docId}/certificates:
 *   get:
 *     summary: The certificates under a document, such as Mandatory Training
 *     tags: [Compliance]
 *     responses:
 *       200: { description: "{ certificates, total }" }
 *   post:
 *     summary: Upload a certificate with its own expiry date
 *     tags: [Compliance]
 *     responses:
 *       201: { description: "{ certificate }" }
 */
const certificates = "/clinicians/:id/documents/:docId/certificates";
router.get(certificates, ...readers, documentParams, requireComplianceRecord, listCertificates);
router.post(certificates, ...fileRoles, documentParams, uploadComplianceFile, validateBody(addCertificateSchema), requireComplianceRecord, addCertificate);
router.patch(`${certificates}/:certificateId`, ...fileRoles, certificateParams, uploadComplianceFile, validateBody(updateCertificateSchema), requireComplianceRecord, updateCertificate);
router.delete(`${certificates}/:certificateId`, ...superAdmin, certificateParams, requireComplianceRecord, deleteCertificate);
router.post(`${certificates}/:certificateId/approve`, ...managers, certificateParams, validateBody(approveComplianceDocSchema), requireComplianceRecord, approveCertificate);
router.post(`${certificates}/:certificateId/reject`, ...managers, certificateParams, validateBody(rejectComplianceDocSchema), requireComplianceRecord, rejectCertificate);

/**
 * @openapi
 * /api/v1/compliance/clinicians/{id}/documents/{docId}/file-link:
 *   post:
 *     summary: A short-lived link to the document's file
 *     description: The clinician (own), compliance_training and super_admin only.
 *     tags: [Compliance]
 *     responses:
 *       201: { description: "{ url, expiresInSeconds }; url is relative to the API base" }
 *       403: { description: This role or user may not open the file }
 * /api/v1/compliance/files/{token}:
 *   get:
 *     summary: Open a file through its link; each opening is logged
 *     tags: [Compliance]
 *     responses:
 *       200: { description: The file }
 *       403: { description: The link has expired or belongs to someone else }
 */
router.post("/clinicians/:id/documents/:docId/file-link", ...fileRoles, documentParams, validateBody(fileLinkSchema), createFileLink);
router.post(`${certificates}/:certificateId/file-link`, ...fileRoles, certificateParams, validateBody(fileLinkSchema), createFileLink);
router.get("/files/:token", ...fileRoles, validateParams(z.object({ token: z.string().max(2000) })), openFile);

/**
 * @openapi
 * /api/v1/compliance/clinicians/{id}/percentage:
 *   get:
 *     summary: The clinician's percentage and each required document that does not count
 *     tags: [Compliance]
 *     responses:
 *       200: { description: "{ percentage, required, valid, shortfalls }" }
 * /api/v1/compliance/clinicians/{id}/pre-start:
 *   get:
 *     summary: Pre-start checklist
 *     tags: [Compliance]
 *     responses:
 *       200: { description: "{ complete, missing, startDate }" }
 * /api/v1/compliance/clinicians/{id}/groups:
 *   get:
 *     summary: The document groups assigned to the clinician, with the state of each document
 *     tags: [Compliance]
 *     responses:
 *       200: { description: The groups }
 *   put:
 *     summary: Assign document groups (super_admin, compliance_training)
 *     tags: [Compliance]
 *     responses:
 *       200: { description: Assigned }
 */
router.get("/clinicians/:id/percentage", ...readers, clinicianParams, requireComplianceRecord, getPercentage);
router.get("/clinicians/:id/pre-start", ...readers, clinicianParams, requireComplianceRecord, getPreStartChecklist);
router.get("/clinicians/:id/groups", ...readers, clinicianParams, requireComplianceRecord, getClinicianComplianceGroups);
router.put("/clinicians/:id/groups", ...managers, clinicianParams, validateBody(assignComplianceGroupsSchema), requireComplianceRecord, assignComplianceGroups);

export default router;
