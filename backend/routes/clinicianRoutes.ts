/**
 * routes/clinicianRoutes.js — Module 3 (Clinician Management)
 *
 * Mounted at /api/clinicians by server.js.
 *
 * Endpoints organized: GET → POST → PUT → PATCH → DELETE (by resource group)
 * Swagger annotations included for all routes
 *
 * UPDATED:
 *   + GET  /:id/compliance-groups        — fetch assigned compliance groups with doc status
 *   + PUT  /:id/compliance-groups        — assign compliance groups to clinician
 *   + PUT  /:id/project-mappings/:mappingId — edit existing project mapping
 */

import { Router, Request, Response, NextFunction } from "express";
import { validateBody, validateParams, validateQuery, idParamSchema, genericListQuerySchema } from "../lib/validation.js";
import { z } from "zod";
import { createClinicianSchema, updateClinicianSchema, addClientHistorySchema, addClinicianLeaveSchema, updateClinicianLeaveSchema, addProjectMappingSchema, addSupervisionLogSchema, rejectComplianceDocSchema, assignComplianceGroupsSchema, updateCPPEDocSchema, updateOnboardingDocSchema, linkClinicianUserSchema, updateClinicianUserLoginSchema, updateSystemAccessSchema, restrictClinicianSchema } from "../lib/validation.js";
import { verifyToken } from "../middleware/auth.js";
import { allowRoles, refuseLeaveDecisionFromClinician } from "../middleware/roleCheck.js";
import { requireClinicianSelf } from "../middleware/clinicianSelfAccess.js";
import { bulkUploadCompliance, getPreStartChecklist, complianceExpiryCron, basicInfoReminderCron } from "../controllers/clinicianComplianceExtra.js";
import { bulkComplianceSchema, setAvailabilitySchema } from "../lib/validation.js";
import { setAvailability, coverSearchHandler, getEntityAccess, getCombinedLeaveBalance } from "../controllers/clinicianCoverController.js";
import { upload, handleMulterError } from "../middleware/upload.js";
import { leaveBalanceRedactionMiddleware } from "../lib/leaveSerializer.js";

import {
  getClinicians,
  createClinician,
  getClinicianById,
  updateClinician,
  linkClinicianUser,
  deleteClinician,
  getClientHistory,
  addClientHistory,
  updateClientHistory,
  updateSystemAccess,
  restrictClinician,
  unrestrictClinician,
  updateClinicianUserLogin,
  resetClinicianUserPassword,
} from "../controllers/clinicianController.js";

import {
  getCompliance,
  upsertDoc,
  approveDoc,
  rejectDoc,
  getClinicianComplianceGroups,
  assignComplianceGroups,
  blobUploadToken,
} from "../controllers/clinicianComplianceController.js";

import {
  getLeave,
  getMyLeave,
  addLeave,
  updateLeave,
  deleteLeave,
} from "../controllers/leaveController.js";

import {
  getProjectMappings,
  createProjectMapping,
  updateProjectMapping,
  deleteProjectMapping,
} from "../controllers/projectMappingController.js";

import {
  getLogs as getSupervisionLogs,
  addLog as addSupervisionLog,
  updateLog as updateSupervisionLog,
  deleteLog as deleteSupervisionLog,
} from "../controllers/supervisionController.js";

import { getCPPE, updateCPPE } from "../controllers/cppeController.js";
import { updateOnboarding, sendWelcomePack } from "../controllers/onboardingController.js";

const router = Router();

/* ─────────────────────────────────────────────────────────── */
/* ROLE-BASED MIDDLEWARE GROUPS                                */
/* ─────────────────────────────────────────────────────────── */

const reader = [
  verifyToken,
  allowRoles("super_admin", "director", "ops_manager", "finance", "training_manager", "workforce_manager", "training", "workforce"),
];

// Review #10 / §10 pt6 (provisional) — finance is NOT a clinician-PROFILE reader. Same
// roles as `reader`/`leaveReader` but with finance removed. Applied to the clinician list
// and the single-profile route only (not to access/pre-start, which keep the wider group).
const profileListReader = [
  verifyToken,
  allowRoles("super_admin", "director", "ops_manager", "training_manager", "workforce_manager", "training", "workforce"),
];
const profileReader = [
  verifyToken,
  allowRoles("super_admin", "director", "ops_manager", "training_manager", "workforce_manager", "clinician"),
];

// Review #4 / AUTH 08 §7.1 — combined leave balance reader: management roles that may see
// summed balances, EXCLUDING compliance_training/training (they never see leave balances).
const combinedLeaveReader = [
  verifyToken,
  allowRoles("super_admin", "director", "finance", "ops_manager", "workforce", "workforce_manager"),
];

const writer = [verifyToken, allowRoles("super_admin", "director", "ops_manager")];
const complianceUploadAuth = [verifyToken, allowRoles("super_admin", "director", "ops_manager", "clinician")];

const admin = [verifyToken, allowRoles("super_admin", "ops_manager")];

const clinicianSelf = [verifyToken, allowRoles("clinician", "super_admin")];

const leaveReader = [
  verifyToken,
  allowRoles(
    "super_admin",
    "director",
    "ops_manager",
    "finance",
    "training_manager",
    "workforce_manager",
    "clinician"
  ),
];

const clinicianLeaveWriter = [
  verifyToken,
  allowRoles("clinician", "super_admin", "director", "ops_manager"),
];

const complianceBulk = [verifyToken, allowRoles("super_admin", "compliance_training", "training")];

/* ═════════════════════════════════════════════════════════ */
/* TAG: CLINICIAN CRUD                                       */
/* ═════════════════════════════════════════════════════════ */

/**
 * @swagger
 * /api/clinicians:
 *   get:
 *     tags:
 *       - Clinician CRUD
 *     summary: List all clinicians
 *     description: Retrieve paginated list of all clinicians with basic info
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *           default: 1
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           default: 10
 *       - in: query
 *         name: search
 *         schema:
 *           type: string
 *           description: Search by name or email
 *     responses:
 *       200:
 *         description: List of clinicians retrieved
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data:
 *                   type: array
 *                   items:
 *                     $ref: '#/components/schemas/Clinician'
 *                 total:
 *                   type: integer
 *                 page:
 *                   type: integer
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Insufficient permissions
 */
router.get("/", ...profileListReader, validateQuery(genericListQuerySchema), getClinicians);

/**
 * @swagger
 * /api/clinicians/{id}:
 *   get:
 *     tags:
 *       - Clinician CRUD
 *     summary: Get clinician by ID
 *     description: Retrieve complete clinician profile with all associated data
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     responses:
 *       200:
 *         description: Clinician profile retrieved
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ClinicianDetail'
 *       404:
 *         description: Clinician not found
 *       401:
 *         description: Unauthorized
 */
// CLN 04 — bulk compliance upload (compliance_training) + scheduled expiry (CRON_SECRET).
router.post("/compliance/bulk", ...complianceBulk, validateBody(bulkComplianceSchema), bulkUploadCompliance);
router.get("/cron/compliance-expiry", complianceExpiryCron);
router.post("/cron/compliance-expiry", complianceExpiryCron);
// CLN 02 — daily missing Basic-Info reminder (CRON_SECRET).
router.get("/cron/basic-info-reminders", basicInfoReminderCron);
router.post("/cron/basic-info-reminders", basicInfoReminderCron);

// CLN 04 — direct-to-Blob client-upload token (large files > serverless body limit).
// Only active when STORAGE_DRIVER=blob; otherwise 409 → client uses the multipart path below.
router.post("/:id/compliance/blob-upload-token", ...complianceUploadAuth, requireClinicianSelf("id"), validateParams(idParamSchema), blobUploadToken);

// CLN 11/05/06 — cover search, entity access + take-off, combined leave (management only).
// Registered before "/:id" so these literal paths are not captured by the id param.
router.get("/cover-search", ...writer, coverSearchHandler);
router.get("/access/:entityType/:entityId", ...reader, getEntityAccess);
router.get("/leave-balance/combined/:entityType/:entityId", ...combinedLeaveReader, getCombinedLeaveBalance);

router.get("/:id", ...profileReader, requireClinicianSelf("id"), leaveBalanceRedactionMiddleware, validateParams(idParamSchema), getClinicianById);
router.get("/:id/compliance/pre-start", ...leaveReader, requireClinicianSelf("id"), validateParams(idParamSchema), getPreStartChecklist);

/**
 * @swagger
 * /api/clinicians/me/leave:
 *   get:
 *     tags:
 *       - Leave Management
 *     summary: Get current clinician's leave records
 *     description: Retrieve leave history for logged-in clinician (self)
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Leave records retrieved
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/LeaveRecord'
 *       401:
 *         description: Unauthorized
 */
router.get("/me/leave", ...clinicianSelf, leaveBalanceRedactionMiddleware, getMyLeave);

/**
 * @swagger
 * /api/clinicians/{id}/compliance:
 *   get:
 *     tags:
 *       - Compliance Management
 *     summary: Get clinician compliance documents
 *     description: Retrieve all compliance documents for a clinician with approval status
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *           enum: [pending, approved, rejected]
 *     responses:
 *       200:
 *         description: Compliance documents retrieved
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/ComplianceDoc'
 *       404:
 *         description: Clinician not found
 */
router.get("/:id/compliance", ...leaveReader, requireClinicianSelf("id"), validateParams(idParamSchema), getCompliance);

/**
 * @swagger
 * /api/clinicians/{id}/compliance-groups:
 *   get:
 *     tags:
 *       - Compliance Management
 *     summary: Get clinician compliance groups
 *     description: Fetch assigned compliance groups and documentation status for clinician
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     responses:
 *       200:
 *         description: Compliance groups retrieved with doc status
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/ComplianceGroup'
 *       404:
 *         description: Clinician not found
 */
router.get("/:id/compliance-groups", ...leaveReader, requireClinicianSelf("id"), validateParams(idParamSchema), getClinicianComplianceGroups);

/**
 * @swagger
 * /api/clinicians/{id}/client-history:
 *   get:
 *     tags:
 *       - Client History
 *     summary: Get clinician client history
 *     description: Retrieve all client interactions and history records for clinician
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *           default: 1
 *     responses:
 *       200:
 *         description: Client history retrieved
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/ClientHistory'
 *       404:
 *         description: Clinician not found
 */
router.get("/:id/client-history", ...reader, validateParams(idParamSchema), getClientHistory);

/**
 * @swagger
 * /api/clinicians/{id}/leave:
 *   get:
 *     tags:
 *       - Leave Management
 *     summary: Get clinician leave records
 *     description: Retrieve leave history and pending requests for specific clinician
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *           enum: [pending, approved, rejected]
 *     responses:
 *       200:
 *         description: Leave records retrieved
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/LeaveRecord'
 *       404:
 *         description: Clinician not found
 */
router.get("/:id/leave", ...leaveReader, requireClinicianSelf("id"), leaveBalanceRedactionMiddleware, validateParams(idParamSchema), getLeave);

/**
 * @swagger
 * /api/clinicians/{id}/project-mappings:
 *   get:
 *     tags:
 *       - Project Mapping
 *     summary: Get clinician project mappings
 *     description: Retrieve all project assignments and finance mappings for clinician
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     responses:
 *       200:
 *         description: Project mappings retrieved
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/ProjectMapping'
 *       404:
 *         description: Clinician not found
 */
router.get("/:id/project-mappings", ...reader, validateParams(idParamSchema), getProjectMappings);

/**
 * @swagger
 * /api/clinicians/{id}/supervision:
 *   get:
 *     tags:
 *       - Supervision
 *     summary: Get supervision logs
 *     description: Retrieve supervision session logs and notes for clinician
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *       - in: query
 *         name: from
 *         schema:
 *           type: string
 *           format: date
 *       - in: query
 *         name: to
 *         schema:
 *           type: string
 *           format: date
 *     responses:
 *       200:
 *         description: Supervision logs retrieved
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/SupervisionLog'
 *       404:
 *         description: Clinician not found
 */
router.get("/:id/supervision", ...leaveReader, requireClinicianSelf("id"), validateParams(idParamSchema), getSupervisionLogs);

/**
 * @swagger
 * /api/clinicians/{id}/cppe:
 *   get:
 *     tags:
 *       - CPPE Management
 *     summary: Get CPPE records
 *     description: Retrieve Continuing Professional Practice Education records
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     responses:
 *       200:
 *         description: CPPE records retrieved
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/CPPE'
 *       404:
 *         description: Clinician not found
 */
router.get("/:id/cppe", ...leaveReader, requireClinicianSelf("id"), validateParams(idParamSchema), getCPPE);

/* ═════════════════════════════════════════════════════════ */
/* TAG: CLINICIAN CREATE                                     */
/* ═════════════════════════════════════════════════════════ */

/**
 * @swagger
 * /api/clinicians:
 *   post:
 *     tags:
 *       - Clinician CRUD
 *     summary: Create new clinician
 *     description: Create a new clinician record with basic profile information
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - firstName
 *               - lastName
 *               - email
 *               - role
 *             properties:
 *               firstName:
 *                 type: string
 *               lastName:
 *                 type: string
 *               email:
 *                 type: string
 *                 format: email
 *               phone:
 *                 type: string
 *               role:
 *                 type: string
 *                 enum: [clinician, senior_clinician, team_lead]
 *               department:
 *                 type: string
 *               qualifications:
 *                 type: array
 *                 items:
 *                   type: string
 *     responses:
 *       201:
 *         description: Clinician created successfully
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Clinician'
 *       400:
 *         description: Invalid input
 *       403:
 *         description: Insufficient permissions
 */
router.post("/", ...writer, validateBody(createClinicianSchema), createClinician);

/**
 * @swagger
 * /api/clinicians/{id}/client-history:
 *   post:
 *     tags:
 *       - Client History
 *     summary: Add client history record
 *     description: Create a new client interaction or encounter record
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - clientName
 *               - date
 *               - type
 *             properties:
 *               clientName:
 *                 type: string
 *               date:
 *                 type: string
 *                 format: date-time
 *               type:
 *                 type: string
 *                 enum: [consultation, follow_up, assessment]
 *               notes:
 *                 type: string
 *               outcome:
 *                 type: string
 *     responses:
 *       201:
 *         description: Client history record created
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ClientHistory'
 *       400:
 *         description: Invalid input
 *       404:
 *         description: Clinician not found
 */
router.post("/:id/client-history", ...writer, validateParams(idParamSchema), validateBody(addClientHistorySchema), addClientHistory);

/**
 * @swagger
 * /api/clinicians/{id}/leave:
 *   post:
 *     tags:
 *       - Leave Management
 *     summary: Create leave request
 *     description: Submit a new leave request for a clinician
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - startDate
 *               - endDate
 *               - type
 *             properties:
 *               startDate:
 *                 type: string
 *                 format: date
 *               endDate:
 *                 type: string
 *                 format: date
 *               type:
 *                 type: string
 *                 enum: [annual, sick, unpaid, sabbatical]
 *               reason:
 *                 type: string
 *     responses:
 *       201:
 *         description: Leave request created
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/LeaveRecord'
 *       400:
 *         description: Invalid dates or overlapping leave
 *       404:
 *         description: Clinician not found
 */
router.post("/:id/leave", ...clinicianLeaveWriter, requireClinicianSelf("id"), refuseLeaveDecisionFromClinician, leaveBalanceRedactionMiddleware, validateParams(idParamSchema), validateBody(addClinicianLeaveSchema), addLeave);

/**
 * @swagger
 * /api/clinicians/{id}/project-mappings:
 *   post:
 *     tags:
 *       - Project Mapping
 *     summary: Create project mapping
 *     description: Assign a clinician to a project for finance tracking
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - projectId
 *               - allocationPercentage
 *             properties:
 *               projectId:
 *                 type: string
 *                 format: uuid
 *               allocationPercentage:
 *                 type: number
 *                 minimum: 0
 *                 maximum: 100
 *               billableRate:
 *                 type: number
 *               startDate:
 *                 type: string
 *                 format: date
 *               endDate:
 *                 type: string
 *                 format: date
 *     responses:
 *       201:
 *         description: Project mapping created
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ProjectMapping'
 *       400:
 *         description: Invalid allocation or project not found
 *       404:
 *         description: Clinician not found
 */
router.post("/:id/project-mappings", ...writer, validateParams(idParamSchema), validateBody(addProjectMappingSchema), createProjectMapping);

/**
 * @swagger
 * /api/clinicians/{id}/supervision:
 *   post:
 *     tags:
 *       - Supervision
 *     summary: Create supervision log
 *     description: Record a supervision session with notes and observations
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - date
 *               - supervisor
 *             properties:
 *               date:
 *                 type: string
 *                 format: date-time
 *               supervisor:
 *                 type: string
 *               duration:
 *                 type: integer
 *                 description: Duration in minutes
 *               notes:
 *                 type: string
 *               topics:
 *                 type: array
 *                 items:
 *                   type: string
 *     responses:
 *       201:
 *         description: Supervision log created
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/SupervisionLog'
 *       400:
 *         description: Invalid input
 *       404:
 *         description: Clinician not found
 */
router.post("/:id/supervision", ...writer, validateParams(idParamSchema), validateBody(addSupervisionLogSchema), addSupervisionLog);

/**
 * @swagger
 * /api/clinicians/{id}/compliance/{docId}/approve:
 *   post:
 *     tags:
 *       - Compliance Management
 *     summary: Approve compliance document
 *     description: Approve a submitted compliance document
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *       - in: path
 *         name: docId
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               approvedNotes:
 *                 type: string
 *     responses:
 *       200:
 *         description: Document approved
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ComplianceDoc'
 *       404:
 *         description: Document or clinician not found
 *       403:
 *         description: Insufficient permissions
 */
router.post("/:id/compliance/:docId/approve", ...admin, validateParams(z.object({ id: z.string().trim().min(1).max(100), docId: z.string().trim().min(1).max(100) })), approveDoc);

/**
 * @swagger
 * /api/clinicians/{id}/compliance/{docId}/reject:
 *   post:
 *     tags:
 *       - Compliance Management
 *     summary: Reject compliance document
 *     description: Reject a submitted compliance document with feedback
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *       - in: path
 *         name: docId
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - rejectionReason
 *             properties:
 *               rejectionReason:
 *                 type: string
 *               feedback:
 *                 type: string
 *     responses:
 *       200:
 *         description: Document rejected
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ComplianceDoc'
 *       400:
 *         description: Rejection reason required
 *       404:
 *         description: Document or clinician not found
 */
router.post("/:id/compliance/:docId/reject", ...admin, validateParams(z.object({ id: z.string().trim().min(1).max(100), docId: z.string().trim().min(1).max(100) })), validateBody(rejectComplianceDocSchema), rejectDoc);

/**
 * @swagger
 * /api/clinicians/{id}/onboarding/welcome:
 *   post:
 *     tags:
 *       - Onboarding
 *     summary: Send welcome pack
 *     description: Send welcome pack and onboarding materials to clinician
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     responses:
 *       200:
 *         description: Welcome pack sent
 *       400:
 *         description: Unable to send welcome pack
 *       404:
 *         description: Clinician not found
 *       403:
 *         description: Insufficient permissions
 */
router.post("/:id/onboarding/welcome", ...admin, validateParams(idParamSchema), sendWelcomePack);

/* ═════════════════════════════════════════════════════════ */
/* TAG: CLINICIAN UPDATE (PUT)                               */
/* ═════════════════════════════════════════════════════════ */

/**
 * @swagger
 * /api/clinicians/{id}:
 *   put:
 *     tags:
 *       - Clinician CRUD
 *     summary: Update clinician profile
 *     description: Update clinician's basic information and profile details
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               firstName:
 *                 type: string
 *               lastName:
 *                 type: string
 *               email:
 *                 type: string
 *                 format: email
 *               phone:
 *                 type: string
 *               role:
 *                 type: string
 *                 enum: [clinician, senior_clinician, team_lead]
 *               department:
 *                 type: string
 *               qualifications:
 *                 type: array
 *                 items:
 *                   type: string
 *               status:
 *                 type: string
 *                 enum: [active, inactive, on_leave]
 *     responses:
 *       200:
 *         description: Clinician updated
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Clinician'
 *       400:
 *         description: Invalid input
 *       404:
 *         description: Clinician not found
 *       403:
 *         description: Insufficient permissions
 */
router.put("/:id", ...writer, validateParams(idParamSchema), validateBody(updateClinicianSchema), updateClinician);
// CLN 11 — a clinician sets their OWN availability (self only); management may also set it.
router.put("/:id/availability", ...clinicianLeaveWriter, requireClinicianSelf("id"), validateParams(idParamSchema), validateBody(setAvailabilitySchema), setAvailability);

/**
 * @swagger
 * /api/clinicians/{id}/client-history/{recordId}:
 *   put:
 *     tags:
 *       - Client History
 *     summary: Update client history record
 *     description: Update existing client interaction record with new information
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *       - in: path
 *         name: recordId
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               clientName:
 *                 type: string
 *               date:
 *                 type: string
 *                 format: date-time
 *               notes:
 *                 type: string
 *               outcome:
 *                 type: string
 *     responses:
 *       200:
 *         description: Client history record updated
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ClientHistory'
 *       404:
 *         description: Record or clinician not found
 */
router.put("/:id/client-history/:recordId", ...writer, validateParams(z.object({ id: z.string().trim().min(1).max(100), recordId: z.string().trim().min(1).max(100) })), validateBody(addClientHistorySchema), updateClientHistory);

/**
 * @swagger
 * /api/clinicians/{id}/leave/{entryId}:
 *   put:
 *     tags:
 *       - Leave Management
 *     summary: Update leave record
 *     description: Modify existing leave request details or status
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *       - in: path
 *         name: entryId
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               startDate:
 *                 type: string
 *                 format: date
 *               endDate:
 *                 type: string
 *                 format: date
 *               type:
 *                 type: string
 *                 enum: [annual, sick, unpaid, sabbatical]
 *               status:
 *                 type: string
 *                 enum: [pending, approved, rejected]
 *               reason:
 *                 type: string
 *     responses:
 *       200:
 *         description: Leave record updated
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/LeaveRecord'
 *       400:
 *         description: Invalid dates
 *       404:
 *         description: Leave entry or clinician not found
 */
router.put("/:id/leave/:entryId", ...writer, leaveBalanceRedactionMiddleware, validateParams(z.object({ id: z.string().trim().min(1).max(100), entryId: z.string().trim().min(1).max(100) })), validateBody(updateClinicianLeaveSchema), updateLeave);

/**
 * @swagger
 * /api/clinicians/{id}/project-mappings/{mappingId}:
 *   put:
 *     tags:
 *       - Project Mapping
 *     summary: Update project mapping
 *     description: Edit existing project allocation and finance mapping
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *       - in: path
 *         name: mappingId
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               allocationPercentage:
 *                 type: number
 *                 minimum: 0
 *                 maximum: 100
 *               billableRate:
 *                 type: number
 *               startDate:
 *                 type: string
 *                 format: date
 *               endDate:
 *                 type: string
 *                 format: date
 *               status:
 *                 type: string
 *                 enum: [active, inactive, archived]
 *     responses:
 *       200:
 *         description: Project mapping updated
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ProjectMapping'
 *       400:
 *         description: Invalid allocation percentage
 *       404:
 *         description: Mapping or clinician not found
 */
router.put("/:id/project-mappings/:mappingId", ...writer, validateParams(z.object({ id: z.string().trim().min(1).max(100), mappingId: z.string().trim().min(1).max(100) })), validateBody(addProjectMappingSchema), updateProjectMapping);

/**
 * @swagger
 * /api/clinicians/{id}/supervision/{logId}:
 *   put:
 *     tags:
 *       - Supervision
 *     summary: Update supervision log
 *     description: Modify existing supervision session record
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *       - in: path
 *         name: logId
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               date:
 *                 type: string
 *                 format: date-time
 *               duration:
 *                 type: integer
 *               notes:
 *                 type: string
 *               topics:
 *                 type: array
 *                 items:
 *                   type: string
 *     responses:
 *       200:
 *         description: Supervision log updated
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/SupervisionLog'
 *       404:
 *         description: Log or clinician not found
 */
router.put("/:id/supervision/:logId", ...clinicianLeaveWriter, requireClinicianSelf("id"), validateParams(z.object({ id: z.string().trim().min(1).max(100), logId: z.string().trim().min(1).max(100) })), validateBody(addSupervisionLogSchema), updateSupervisionLog);

/**
 * @swagger
 * /api/clinicians/{id}/compliance/{docId}:
 *   patch:
 *     tags:
 *       - Compliance Management
 *     summary: Upload/update compliance document
 *     description: Upload or update a compliance document with file attachment
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *       - in: path
 *         name: docId
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             properties:
 *               file:
 *                 type: string
 *                 format: binary
 *               notes:
 *                 type: string
 *     responses:
 *       200:
 *         description: Compliance document uploaded/updated
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ComplianceDoc'
 *       400:
 *         description: No file provided or invalid format
 *       404:
 *         description: Document or clinician not found
 */
router.patch("/:id/compliance/:docId", ...complianceUploadAuth, requireClinicianSelf("id"), validateParams(z.object({ id: z.string().trim().min(1).max(100), docId: z.string().trim().min(1).max(100) })), upload.single("file"), handleMulterError, upsertDoc);

/**
 * @swagger
 * /api/clinicians/{id}/compliance-groups:
 *   put:
 *     tags:
 *       - Compliance Management
 *     summary: Assign compliance groups
 *     description: Assign one or more compliance groups to a clinician
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - groupIds
 *             properties:
 *               groupIds:
 *                 type: array
 *                 items:
 *                   type: string
 *                   format: uuid
 *     responses:
 *       200:
 *         description: Compliance groups assigned
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/ComplianceGroup'
 *       400:
 *         description: Invalid group IDs
 *       404:
 *         description: Clinician not found
 *       403:
 *         description: Insufficient permissions
 */
router.put("/:id/compliance-groups", ...admin, validateParams(idParamSchema), validateBody(assignComplianceGroupsSchema), assignComplianceGroups);

/**
 * @swagger
 * /api/clinicians/{id}/cppe:
 *   put:
 *     tags:
 *       - CPPE Management
 *     summary: Update CPPE records
 *     description: Update Continuing Professional Practice Education records
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               hoursCompleted:
 *                 type: integer
 *               targetHours:
 *                 type: integer
 *               courses:
 *                 type: array
 *                 items:
 *                   type: object
 *                   properties:
 *                     title:
 *                       type: string
 *                     provider:
 *                       type: string
 *                     hoursEarned:
 *                       type: integer
 *                     completionDate:
 *                       type: string
 *                       format: date
 *     responses:
 *       200:
 *         description: CPPE records updated
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/CPPE'
 *       400:
 *         description: Invalid input
 *       404:
 *         description: Clinician not found
 */
router.put("/:id/cppe", ...writer, validateParams(idParamSchema), validateBody(updateCPPEDocSchema), updateCPPE);

/**
 * @swagger
 * /api/clinicians/{id}/onboarding:
 *   put:
 *     tags:
 *       - Onboarding
 *     summary: Update onboarding status
 *     description: Update clinician onboarding progress and completion status
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               stage:
 *                 type: string
 *                 enum: [not_started, in_progress, completed]
 *               induction:
 *                 type: boolean
 *               training:
 *                 type: boolean
 *               documentation:
 *                 type: boolean
 *               notes:
 *                 type: string
 *     responses:
 *       200:
 *         description: Onboarding status updated
 *       400:
 *         description: Invalid input
 *       404:
 *         description: Clinician not found
 */
router.put("/:id/onboarding", ...writer, validateParams(idParamSchema), validateBody(updateOnboardingDocSchema), updateOnboarding);

/* ═════════════════════════════════════════════════════════ */
/* TAG: CLINICIAN PATCH (SPECIAL OPERATIONS)                 */
/* ═════════════════════════════════════════════════════════ */

/**
 * @swagger
 * /api/clinicians/{id}/link-user:
 *   patch:
 *     tags:
 *       - Clinician CRUD
 *     summary: Link user to clinician
 *     description: Associate a user account with a clinician record
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - userId
 *             properties:
 *               userId:
 *                 type: string
 *                 format: uuid
 *     responses:
 *       200:
 *         description: User linked to clinician
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Clinician'
 *       400:
 *         description: Invalid user ID
 *       404:
 *         description: Clinician or user not found
 *       403:
 *         description: Insufficient permissions
 */
router.patch("/:id/link-user", ...admin, validateParams(idParamSchema), validateBody(linkClinicianUserSchema), linkClinicianUser);

/**
 * @swagger
 * /api/clinicians/{id}/user-login:
 *   patch:
 *     tags:
 *       - Clinician CRUD
 *     summary: Update clinician user login
 *     description: Update login credentials and user authentication settings
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               email:
 *                 type: string
 *                 format: email
 *               username:
 *                 type: string
 *               status:
 *                 type: string
 *                 enum: [active, inactive, locked]
 *     responses:
 *       200:
 *         description: User login updated
 *       400:
 *         description: Invalid input
 *       404:
 *         description: Clinician not found
 */
router.patch("/:id/user-login", ...admin, validateParams(idParamSchema), validateBody(updateClinicianUserLoginSchema), updateClinicianUserLogin);

/**
 * @swagger
 * /api/clinicians/{id}/client-history/{recordId}/system-access:
 *   patch:
 *     tags:
 *       - Client History
 *     summary: Update system access for client record
 *     description: Modify system access permissions or status for a client history record
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *       - in: path
 *         name: recordId
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               accessLevel:
 *                 type: string
 *                 enum: [none, read, write, admin]
 *               enabled:
 *                 type: boolean
 *     responses:
 *       200:
 *         description: System access updated
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ClientHistory'
 *       404:
 *         description: Record or clinician not found
 */
router.patch("/:id/client-history/:recordId/system-access", ...writer, validateParams(z.object({ id: z.string().trim().min(1).max(100), recordId: z.string().trim().min(1).max(100) })), validateBody(updateSystemAccessSchema), updateSystemAccess);

/**
 * @swagger
 * /api/clinicians/{id}/restrict:
 *   patch:
 *     tags:
 *       - Clinician CRUD
 *     summary: Restrict clinician access
 *     description: Globally restrict a clinician's system access (compliance or disciplinary)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               reason:
 *                 type: string
 *               duration:
 *                 type: integer
 *                 description: Duration in days (0 for indefinite)
 *     responses:
 *       200:
 *         description: Clinician access restricted
 *       400:
 *         description: Invalid input
 *       404:
 *         description: Clinician not found
 *       403:
 *         description: Insufficient permissions
 */
router.patch("/:id/restrict", ...admin, validateParams(idParamSchema), validateBody(restrictClinicianSchema), restrictClinician);

/**
 * @swagger
 * /api/clinicians/{id}/unrestrict:
 *   patch:
 *     tags:
 *       - Clinician CRUD
 *     summary: Unrestrict clinician access
 *     description: Remove access restrictions and restore clinician's system access
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     responses:
 *       200:
 *         description: Clinician access unrestricted
 *       404:
 *         description: Clinician not found
 *       403:
 *         description: Insufficient permissions
 */
router.patch("/:id/unrestrict", ...admin, validateParams(idParamSchema), unrestrictClinician);

/* ═════════════════════════════════════════════════════════ */
/* TAG: CLINICIAN DELETE                                     */
/* ═════════════════════════════════════════════════════════ */

/**
 * @swagger
 * /api/clinicians/{id}:
 *   delete:
 *     tags:
 *       - Clinician CRUD
 *     summary: Delete clinician
 *     description: Permanently delete a clinician record and associated data
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     responses:
 *       204:
 *         description: Clinician deleted
 *       404:
 *         description: Clinician not found
 *       403:
 *         description: Insufficient permissions
 *       409:
 *         description: Cannot delete - clinician has active assignments
 */
router.delete("/:id", ...admin, validateParams(idParamSchema), deleteClinician);

/**
 * @swagger
 * /api/clinicians/{id}/leave/{entryId}:
 *   delete:
 *     tags:
 *       - Leave Management
 *     summary: Delete leave record
 *     description: Remove a leave record from the system
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *       - in: path
 *         name: entryId
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     responses:
 *       204:
 *         description: Leave record deleted
 *       404:
 *         description: Leave entry or clinician not found
 *       403:
 *         description: Insufficient permissions
 */
router.delete("/:id/leave/:entryId", ...writer, leaveBalanceRedactionMiddleware, validateParams(z.object({ id: z.string().trim().min(1).max(100), entryId: z.string().trim().min(1).max(100) })), deleteLeave);

/**
 * @swagger
 * /api/clinicians/{id}/project-mappings/{mappingId}:
 *   delete:
 *     tags:
 *       - Project Mapping
 *     summary: Delete project mapping
 *     description: Remove a project mapping and assignment from clinician
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *       - in: path
 *         name: mappingId
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     responses:
 *       204:
 *         description: Project mapping deleted
 *       404:
 *         description: Mapping or clinician not found
 *       403:
 *         description: Insufficient permissions
 */
router.delete("/:id/project-mappings/:mappingId", ...writer, validateParams(z.object({ id: z.string().trim().min(1).max(100), mappingId: z.string().trim().min(1).max(100) })), deleteProjectMapping);

/**
 * @swagger
 * /api/clinicians/{id}/supervision/{logId}:
 *   delete:
 *     tags:
 *       - Supervision
 *     summary: Delete supervision log
 *     description: Remove a supervision session record
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *       - in: path
 *         name: logId
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     responses:
 *       204:
 *         description: Supervision log deleted
 *       404:
 *         description: Log or clinician not found
 *       403:
 *         description: Insufficient permissions
 */
router.delete("/:id/supervision/:logId", ...admin, validateParams(z.object({ id: z.string().trim().min(1).max(100), logId: z.string().trim().min(1).max(100) })), deleteSupervisionLog);

/**
 * @swagger
 * /api/clinicians/{id}/reset-login-password:
 *   post:
 *     tags:
 *       - Clinician CRUD
 *     summary: Reset clinician user password
 *     description: Reset login password for clinician user account
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               tempPassword:
 *                 type: string
 *                 description: Optional temporary password to set
 *     responses:
 *       200:
 *         description: Password reset successful
 *       400:
 *         description: Invalid request
 *       404:
 *         description: Clinician or user not found
 *       403:
 *         description: Insufficient permissions
 */
router.post("/:id/reset-login-password", ...admin, validateParams(idParamSchema), resetClinicianUserPassword);

/* ─────────────────────────────────────────────────────────── */
/* EXPORT ROUTER                                               */
/* ─────────────────────────────────────────────────────────── */

export default router;