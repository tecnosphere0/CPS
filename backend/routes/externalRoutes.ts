/** Module 05 ROT 14 — what other systems may read. Mounted at /api/v1/external in server.ts. */
import { Router } from "express";
import { getExternalRota } from "../controllers/externalRotaController.js";
import { externalRotaQuerySchema, validateQuery } from "../lib/validation.js";
import { limitPerKey } from "../middleware/keyRateLimit.js";
import { requireScope } from "../middleware/serviceAccount.js";

const router: Router = Router();

/**
 * @swagger
 * /api/v1/external/rota:
 *   get:
 *     tags:
 *       - External
 *     summary: The rota, for another system
 *     description: >
 *       Date, client, practice, clinician name and type, hours and status of each shift. Needs an API key with the
 *       scope read:rota as the bearer token. A clinician who is off is "absent", without the reason.
 *     parameters:
 *       - { in: query, name: from, required: true, schema: { type: string, format: date } }
 *       - { in: query, name: to, required: true, schema: { type: string, format: date } }
 *       - { in: query, name: client_id, schema: { type: string } }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: page_size, schema: { type: integer, default: 200, maximum: 500 } }
 *     responses:
 *       200: { description: "One page of shifts, with total, page, page_size and pages" }
 *       401: { description: No valid key }
 *       403: { description: The key does not have the scope }
 *       429: { description: "Too many requests with this key; Retry-After says when it can go on" }
 */
router.get("/rota", requireScope("read:rota"), limitPerKey, validateQuery(externalRotaQuerySchema), getExternalRota);

export default router;
