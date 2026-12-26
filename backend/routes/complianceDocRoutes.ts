import { z } from "zod";
/**
 * routes/complianceDocRoutes.js — Compliance Document & Group Management
 *
 * Mount in server.js: app.use("/api/v1/compliance", complianceDocRoutes, complianceRoutes);
 *
 * Endpoints organized: GET → POST → PUT → DELETE (by resource group)
 * Full Swagger annotations included for all routes
 */

import { Router, Request, Response, NextFunction } from "express";
import { verifyToken } from "../middleware/auth.js";
import { allowRoles } from "../middleware/roleCheck.js";
import { COMPLIANCE_MANAGERS, COMPLIANCE_STAFF } from "../lib/complianceAccess.js";
import {
  validateBody,
  validateParams,
  validateQuery,
  idParamSchema,
  catalogueQuerySchema,
  documentGroupQuerySchema,
  createComplianceDocSchema,
  updateComplianceDocSchema,
  createDocumentGroupSchema,
  updateDocumentGroupSchema,
  duplicateDocumentGroupSchema,
} from "../lib/validation.js";
import {
  getComplianceDocs,
  getComplianceDocStats,
  getComplianceDocById,
  createComplianceDoc,
  updateComplianceDoc,
  deleteComplianceDoc,
  getDocumentGroups,
  getDocumentGroupById,
  getGroupsForEntity,
  createDocumentGroup,
  updateDocumentGroup,
  deleteDocumentGroup,
  duplicateDocumentGroup,
} from "../controllers/complianceDocController.js";

const router = Router();

/* ─────────────────────────────────────────────────────────── */
/* ROLE-BASED MIDDLEWARE GROUPS                                */
/* ─────────────────────────────────────────────────────────── */

// Module 06 section 4: the catalogue is edited by super_admin and compliance_training, read by the
// staff roles with access to compliance, and closed to finance and clinicians. Only super_admin deletes.
const superOnly = [verifyToken, allowRoles("super_admin")];
const catalogueEditors = [verifyToken, allowRoles(...COMPLIANCE_MANAGERS)];
const readers = [verifyToken, allowRoles(...COMPLIANCE_STAFF)];
// The groups are also how Module 02 sets up the documents of PCNs and practices, so the roles that
// did that before still can. They do not take part in the compliance percentage.
const groupEditors = [verifyToken, allowRoles(...COMPLIANCE_MANAGERS, "ops_manager", "director")];

/* ═════════════════════════════════════════════════════════ */
/* TAG: COMPLIANCE DOCUMENTS — GET                            */
/* ═════════════════════════════════════════════════════════ */

/**
 * @swagger
 * /api/v1/compliance/catalogue:
 *   get:
 *     tags:
 *       - Compliance Documents
 *     summary: List all compliance documents
 *     description: Retrieve all compliance documents with optional filtering by category, status, or assigned group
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
 *         name: category
 *         schema:
 *           type: string
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *           enum: [active, archived]
 *       - in: query
 *         name: search
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: List of compliance documents retrieved
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data:
 *                   type: array
 *                   items:
 *                     $ref: '#/components/schemas/ComplianceDocument'
 *                 total:
 *                   type: integer
 *                 page:
 *                   type: integer
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Insufficient permissions
 */
router.get("/catalogue", ...readers, validateQuery(catalogueQuerySchema), getComplianceDocs);

/**
 * @swagger
 * /api/v1/compliance/catalogue/stats:
 *   get:
 *     tags:
 *       - Compliance Documents
 *     summary: Get compliance document statistics
 *     description: Retrieve summary statistics - document counts by category, status, and compliance groups
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Compliance document statistics retrieved
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 totalDocuments:
 *                   type: integer
 *                 byCategory:
 *                   type: object
 *                   additionalProperties:
 *                     type: integer
 *                 byStatus:
 *                   type: object
 *                   additionalProperties:
 *                     type: integer
 *                 byGroup:
 *                   type: object
 *                   additionalProperties:
 *                     type: integer
 *       401:
 *         description: Unauthorized
 */
router.get("/catalogue/stats", ...readers, getComplianceDocStats);

/**
 * @swagger
 * /api/v1/compliance/catalogue/{id}:
 *   get:
 *     tags:
 *       - Compliance Documents
 *     summary: Get compliance document by ID
 *     description: Retrieve a single compliance document with all details and assigned groups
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
 *         description: Compliance document retrieved
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ComplianceDocumentDetail'
 *       404:
 *         description: Document not found
 *       401:
 *         description: Unauthorized
 */
router.get("/catalogue/:id", ...readers, validateParams(idParamSchema), getComplianceDocById);

/**
 * @swagger
 * /api/v1/compliance/groups:
 *   get:
 *     tags:
 *       - Compliance Groups
 *     summary: List all compliance groups
 *     description: Retrieve all compliance document groups with member counts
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
 *         name: status
 *         schema:
 *           type: string
 *           enum: [active, archived]
 *       - in: query
 *         name: search
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: List of compliance groups retrieved
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data:
 *                   type: array
 *                   items:
 *                     $ref: '#/components/schemas/ComplianceGroup'
 *                 total:
 *                   type: integer
 *                 page:
 *                   type: integer
 *       401:
 *         description: Unauthorized
 */
router.get("/groups", ...readers, validateQuery(documentGroupQuerySchema), getDocumentGroups);

/**
 * @swagger
 * /api/v1/compliance/groups/for-entity/{entityType}:
 *   get:
 *     tags:
 *       - Compliance Groups
 *     summary: Get groups for entity type
 *     description: Retrieve compliance groups applicable to a specific entity type (Clinician, PCN, Practice)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: entityType
 *         required: true
 *         schema:
 *           type: string
 *           enum: [Clinician, PCN, Practice]
 *     responses:
 *       200:
 *         description: Groups for entity type retrieved
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/ComplianceGroup'
 *       400:
 *         description: Invalid entity type
 *       401:
 *         description: Unauthorized
 */
router.get("/groups/for-entity/:entityType", ...readers, validateParams(z.object({ entityType: z.string().trim().min(1).max(50) })), getGroupsForEntity);

/**
 * @swagger
 * /api/v1/compliance/groups/{id}:
 *   get:
 *     tags:
 *       - Compliance Groups
 *     summary: Get compliance group by ID
 *     description: Retrieve a single compliance group with all assigned documents and members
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
 *         description: Compliance group retrieved
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ComplianceGroupDetail'
 *       404:
 *         description: Group not found
 *       401:
 *         description: Unauthorized
 */
router.get("/groups/:id", ...readers, validateParams(idParamSchema), getDocumentGroupById);

/* ═════════════════════════════════════════════════════════ */
/* TAG: COMPLIANCE DOCUMENTS — POST                           */
/* ═════════════════════════════════════════════════════════ */

/**
 * @swagger
 * /api/v1/compliance/catalogue:
 *   post:
 *     tags:
 *       - Compliance Documents
 *     summary: Create compliance document
 *     description: Create a new compliance document template that can be assigned to groups
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - title
 *               - category
 *             properties:
 *               title:
 *                 type: string
 *               category:
 *                 type: string
 *               description:
 *                 type: string
 *               renewalFrequency:
 *                 type: string
 *                 enum: [annual, biennial, triennial, on_demand]
 *               expiryDays:
 *                 type: integer
 *               status:
 *                 type: string
 *                 enum: [active, archived]
 *     responses:
 *       201:
 *         description: Compliance document created
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ComplianceDocument'
 *       400:
 *         description: Invalid input
 *       403:
 *         description: Insufficient permissions
 */
router.post("/catalogue", ...catalogueEditors, validateBody(createComplianceDocSchema), createComplianceDoc);

/**
 * @swagger
 * /api/v1/compliance/groups:
 *   post:
 *     tags:
 *       - Compliance Groups
 *     summary: Create compliance group
 *     description: Create a new compliance group and assign documents to it
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - name
 *               - entityType
 *               - documentIds
 *             properties:
 *               name:
 *                 type: string
 *               description:
 *                 type: string
 *               entityType:
 *                 type: string
 *                 enum: [Clinician, PCN, Practice]
 *               documentIds:
 *                 type: array
 *                 items:
 *                   type: string
 *                   format: uuid
 *               status:
 *                 type: string
 *                 enum: [active, archived]
 *     responses:
 *       201:
 *         description: Compliance group created
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ComplianceGroup'
 *       400:
 *         description: Invalid input or documents not found
 *       403:
 *         description: Insufficient permissions
 */
router.post("/groups", ...groupEditors, validateBody(createDocumentGroupSchema), createDocumentGroup);

/**
 * @swagger
 * /api/v1/compliance/groups/{id}/duplicate:
 *   post:
 *     tags:
 *       - Compliance Groups
 *     summary: Duplicate compliance group
 *     description: Clone an existing compliance group with all its documents and settings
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
 *               newName:
 *                 type: string
 *                 description: Name for the cloned group (optional, auto-generated if not provided)
 *     responses:
 *       201:
 *         description: Compliance group duplicated
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ComplianceGroup'
 *       404:
 *         description: Group not found
 *       403:
 *         description: Insufficient permissions
 */
router.post("/groups/:id/duplicate", ...groupEditors, validateParams(idParamSchema), validateBody(duplicateDocumentGroupSchema), duplicateDocumentGroup);

/* ═════════════════════════════════════════════════════════ */
/* TAG: COMPLIANCE DOCUMENTS — PUT                            */
/* ═════════════════════════════════════════════════════════ */

/**
 * @swagger
 * /api/v1/compliance/catalogue/{id}:
 *   put:
 *     tags:
 *       - Compliance Documents
 *     summary: Update compliance document
 *     description: Update compliance document properties, category, renewal frequency, etc.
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
 *               title:
 *                 type: string
 *               category:
 *                 type: string
 *               description:
 *                 type: string
 *               renewalFrequency:
 *                 type: string
 *                 enum: [annual, biennial, triennial, on_demand]
 *               expiryDays:
 *                 type: integer
 *               status:
 *                 type: string
 *                 enum: [active, archived]
 *     responses:
 *       200:
 *         description: Compliance document updated
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ComplianceDocument'
 *       400:
 *         description: Invalid input
 *       404:
 *         description: Document not found
 *       403:
 *         description: Insufficient permissions
 */
router.put("/catalogue/:id", ...catalogueEditors, validateParams(idParamSchema), validateBody(updateComplianceDocSchema), updateComplianceDoc);

/**
 * @swagger
 * /api/v1/compliance/groups/{id}:
 *   put:
 *     tags:
 *       - Compliance Groups
 *     summary: Update compliance group
 *     description: Update compliance group name, description, and assigned documents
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
 *               name:
 *                 type: string
 *               description:
 *                 type: string
 *               documentIds:
 *                 type: array
 *                 items:
 *                   type: string
 *                   format: uuid
 *               status:
 *                 type: string
 *                 enum: [active, archived]
 *     responses:
 *       200:
 *         description: Compliance group updated
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ComplianceGroup'
 *       400:
 *         description: Invalid input
 *       404:
 *         description: Group not found
 *       403:
 *         description: Insufficient permissions
 */
router.put("/groups/:id", ...groupEditors, validateParams(idParamSchema), validateBody(updateDocumentGroupSchema), updateDocumentGroup);

/* ═════════════════════════════════════════════════════════ */
/* TAG: COMPLIANCE DOCUMENTS — DELETE                         */
/* ═════════════════════════════════════════════════════════ */

/**
 * @swagger
 * /api/v1/compliance/catalogue/{id}:
 *   delete:
 *     tags:
 *       - Compliance Documents
 *     summary: Delete compliance document
 *     description: Permanently delete a compliance document and remove it from all groups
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
 *         description: Compliance document deleted
 *       404:
 *         description: Document not found
 *       403:
 *         description: Insufficient permissions (super_admin only)
 *       409:
 *         description: Cannot delete - document is assigned to active groups
 */
router.delete("/catalogue/:id", ...superOnly, validateParams(idParamSchema), deleteComplianceDoc);

/**
 * @swagger
 * /api/v1/compliance/groups/{id}:
 *   delete:
 *     tags:
 *       - Compliance Groups
 *     summary: Delete compliance group
 *     description: Permanently delete a compliance group and unassign all members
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
 *         description: Compliance group deleted
 *       404:
 *         description: Group not found
 *       403:
 *         description: Insufficient permissions (super_admin only)
 *       409:
 *         description: Cannot delete - group has active members
 */
router.delete("/groups/:id", ...superOnly, validateParams(idParamSchema), deleteDocumentGroup);

/* ─────────────────────────────────────────────────────────── */
/* EXPORT ROUTER                                               */
/* ─────────────────────────────────────────────────────────── */

export default router;