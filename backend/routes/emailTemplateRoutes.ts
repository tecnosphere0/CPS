/**
 * routes/emailTemplateRoutes.ts — Module 02 / CLI 08 (Email Templates)
 *
 * CRUD + render for reusable email templates (scope: PCN | Practice | Surgery).
 *
 * RBAC — finalized per §10.3:
 *   create / update / delete / render → super_admin, director, ops_manager.
 *   read (list / get)                 → the same group plus finance (read-only).
 *   compliance_training and all other roles have no access.
 */

import { Router } from "express";
import { verifyToken } from "../middleware/auth.js";
import { allowRoles } from "../middleware/roleCheck.js";
import {
  validateBody,
  validateParams,
  validateQuery,
  idParamSchema,
  createEmailTemplateSchema,
  updateEmailTemplateSchema,
  emailTemplateListQuerySchema,
  renderEmailTemplateSchema,
} from "../lib/validation.js";
import {
  createEmailTemplate,
  listEmailTemplates,
  getEmailTemplate,
  updateEmailTemplate,
  deleteEmailTemplate,
  renderEmailTemplate,
} from "../controllers/emailTemplateController.js";

const router = Router();

// Manage group (create/update/delete/render) and read group (adds finance, read-only).
const admin    = [verifyToken, allowRoles("super_admin", "director", "ops_manager")];
const adminFin = [verifyToken, allowRoles("super_admin", "director", "ops_manager", "finance")];

/**
 * @swagger
 * tags:
 *   - name: Email Templates
 *     description: Reusable email templates (PCN / Practice / Surgery) with merge fields
 */

router.get("/", ...adminFin, validateQuery(emailTemplateListQuerySchema), listEmailTemplates);
router.get("/:id", ...adminFin, validateParams(idParamSchema), getEmailTemplate);
router.post("/", ...admin, validateBody(createEmailTemplateSchema), createEmailTemplate);
router.post(
  "/:id/render",
  ...admin,
  validateParams(idParamSchema),
  validateBody(renderEmailTemplateSchema),
  renderEmailTemplate
);
router.put(
  "/:id",
  ...admin,
  validateParams(idParamSchema),
  validateBody(updateEmailTemplateSchema),
  updateEmailTemplate
);
router.delete("/:id", ...admin, validateParams(idParamSchema), deleteEmailTemplate);

export default router;
