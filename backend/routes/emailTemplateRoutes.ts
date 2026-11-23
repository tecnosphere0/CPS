/**
 * routes/emailTemplateRoutes.ts — Module 02 / CLI 08 (Email Templates)
 *
 * CRUD + render for reusable email templates (scope: PCN | Practice | Surgery).
 *
 * RBAC — PROVISIONAL, BLOCKED on CPS §10.3 + §10.11:
 *   create/update/delete and read/render are all guarded by the EXISTING
 *   client-management admin write group (super_admin, director, ops_manager) —
 *   the same group that guards createICB / createPCN / createPractice and the
 *   mass-email send. The exact set of roles permitted to create/edit templates is
 *   a pending CPS decision; this guard is a reuse of the existing group, NOT a new
 *   or changed role. Do not relax without CPS confirmation.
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

// Provisional admin group (see header note). Mirrors clientRoutes' `admin`.
const admin = [verifyToken, allowRoles("super_admin", "director", "ops_manager")];

/**
 * @swagger
 * tags:
 *   - name: Email Templates
 *     description: Reusable email templates (PCN / Practice / Surgery) with merge fields
 */

router.get("/", ...admin, validateQuery(emailTemplateListQuerySchema), listEmailTemplates);
router.get("/:id", ...admin, validateParams(idParamSchema), getEmailTemplate);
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
