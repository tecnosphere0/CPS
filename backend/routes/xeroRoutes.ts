import { Router } from "express";
import * as xeroController from "../controllers/xeroController.js";
import { verifyToken, optionalAuth } from "../middleware/auth.js";
import { allowRoles } from "../middleware/roleCheck.js";
import { validateBody, validateQuery, genericListQuerySchema, xeroSyncContactSchema } from "../lib/validation.js";
import { z } from "zod";

const router = Router();

/**
 * @swagger
 * tags:
 *   - name: Xero - GET
 *     description: Xero integration read endpoints (Super Admin only)
 *   - name: Xero - POST
 *     description: Xero integration action endpoints (Super Admin only)
 */

// ===========================================================
// GET ROUTES
// ===========================================================

/**
 * @swagger
 * /api/xero/connect:
 *   get:
 *     summary: Get Xero OAuth authorization URL
 *     tags: [Xero - GET]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Successfully generated authorization URL
 *       500:
 *         description: Server error
 */
router.get("/connect", verifyToken, allowRoles("super_admin"), xeroController.connectXero);

/**
 * @swagger
 * /api/xero/callback:
 *   get:
 *     summary: Xero OAuth callback endpoint
 *     tags: [Xero - GET]
 *     parameters:
 *       - in: query
 *         name: code
 *         schema:
 *           type: string
 *         description: Authorization code returned by Xero
 *     responses:
 *       200:
 *         description: Successfully processed callback and exchanged token
 *       500:
 *         description: Server error
 */
router.get("/callback", optionalAuth, validateQuery(z.object({ code: z.string().optional(), state: z.string().optional() }).passthrough()), xeroController.callbackXero);

/**
 * @swagger
 * /api/xero/status:
 *   get:
 *     summary: Get current Xero connection status
 *     tags: [Xero - GET]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Connection status object
 *       500:
 *         description: Server error
 */
router.get("/status", verifyToken, allowRoles("super_admin"), xeroController.getXeroStatus);

/**
 * @swagger
 * /api/xero/contacts:
 *   get:
 *     summary: Get all Xero contacts for connected tenant
 *     tags: [Xero - GET]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: List of Xero contacts
 *       500:
 *         description: Server error
 */
router.get("/contacts", verifyToken, allowRoles("super_admin"), validateQuery(genericListQuerySchema), xeroController.getContacts);

/**
 * @swagger
 * /api/xero/sync-status:
 *   get:
 *     summary: Get sync status for all clients and clinicians
 *     tags: [Xero - GET]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: List of entity sync statuses
 *       500:
 *         description: Server error
 */
router.get("/sync-status", verifyToken, allowRoles("super_admin"), validateQuery(genericListQuerySchema), xeroController.getSyncStatus);

/**
 * @swagger
 * /api/xero/audit-log:
 *   get:
 *     summary: Get Xero audit log entries
 *     tags: [Xero - GET]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: List of audit log entries
 *       500:
 *         description: Server error
 */
router.get("/audit-log", verifyToken, allowRoles("super_admin"), validateQuery(genericListQuerySchema), xeroController.getAuditLog);

// ===========================================================
// POST ROUTES
// ===========================================================

/**
 * @swagger
 * /api/xero/disconnect:
 *   post:
 *     summary: Disconnect Xero and revoke tokens
 *     tags: [Xero - POST]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Successfully disconnected
 *       500:
 *         description: Server error
 */
router.post("/disconnect", verifyToken, allowRoles("super_admin"), xeroController.disconnectXero);

/**
 * @swagger
 * /api/xero/sync:
 *   post:
 *     summary: Sync a specific contact to Xero
 *     tags: [Xero - POST]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               entityId:
 *                 type: string
 *               entityType:
 *                 type: string
 *                 enum: [client, clinician]
 *     responses:
 *       200:
 *         description: Successfully synced contact
 *       500:
 *         description: Server error
 */
router.post("/sync", verifyToken, allowRoles("super_admin"), validateBody(xeroSyncContactSchema), xeroController.syncContact);

export default router;
