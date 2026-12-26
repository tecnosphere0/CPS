/** Module 06 CMP 14: the compliance that other systems may read. Mounted at /api/v1/external/compliance in server.ts. */
import { Router } from "express";
import { getExternalCompliance } from "../controllers/externalComplianceController.js";
import { requireScope } from "../middleware/serviceAccount.js";

const router: Router = Router();

/**
 * @openapi
 * /api/v1/external/compliance:
 *   get:
 *     tags: [External]
 *     summary: The compliance of the current clinicians, for another system
 *     description: >
 *       Clinician name and type, compliance percentage and, for each required document, its type, status and expiry
 *       date. No files. Needs an API key with the scope read:compliance as the bearer token.
 *     responses:
 *       200: { description: "{ total, clinicians }" }
 *       401: { description: No valid key }
 *       403: { description: The key does not have the scope }
 */
router.get("/", requireScope("read:compliance"), getExternalCompliance);

export default router;
