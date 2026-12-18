/**
 * routes/contractRoutes.ts — Module 04 (Contract Management) API, mounted at /api/contracts.
 *
 * RBAC (A-pt13 [§10 pt13]): the `manage` group is super_admin / director / ops_manager. finance
 * is deliberately EXCLUDED → 403 on every contract-record endpoint (finance sees dashboard figures
 * in M09/M13, not contract records); clinician and any other role are excluded too. ops_manager is
 * further scoped to contracts they own (createdBy) by requireContractManage on writes and in the
 * controller on reads. Every input is Zod-validated before the handler (AUTH 14).
 */

import { Router } from "express";
import { z } from "zod";
import { verifyToken } from "../middleware/auth.js";
import { allowRoles } from "../middleware/roleCheck.js";
import { requireContractManage } from "../middleware/contractManageAccess.js";
import {
  validateBody,
  validateParams,
  validateQuery,
  idParamSchema,
  createContractSchema,
  updateContractSchema,
  contractDocumentSchema,
  contractDocumentAccessSchema,
  addContractAdjustmentSchema,
  setContractRequiredSkillsSchema,
  contractListQuerySchema,
  sendForSignatureSchema,
  approveRenewalSchema,
  renewalPresentationSchema,
  setAssignedCliniciansSchema,
} from "../lib/validation.js";
import {
  listContracts,
  getContract,
  createContract,
  updateContract,
  deleteContract,
  listContractDocuments,
  addContractDocument,
  logContractDocumentAccess,
  listContractAdjustments,
  addContractAdjustment,
  getRequiredSkills,
  setRequiredSkills,
  getSuitableClinicians,
  setAssignedClinicians,
  getContractFinanceSummary,
} from "../controllers/contractController.js";
import {
  sendForSignature,
  docusignStatusCron,
  docusignWebhook,
} from "../controllers/contractSigningController.js";
import {
  renewalCron,
  renewalWindows,
  approveRenewal,
  getRenewalPresentation,
  setRenewalPresentation,
} from "../controllers/contractRenewalController.js";

const router = Router();

// A-pt13: manage roles only. finance / clinician / others fall through to 403 here.
const manage = [verifyToken, allowRoles("super_admin", "director", "ops_manager")];

const docAccessParams = z.object({
  id: z.string().trim().min(1).max(100),
  docRef: z.string().trim().min(1).max(200),
});

/* ── CON 03 — DocuSign cron + webhook (CRON_SECRET / webhook secret; NO user session) ──
 * Registered before "/:id" so the static segments are never captured as a contract id. */
router.get("/cron/docusign-status", docusignStatusCron);
router.post("/cron/docusign-status", docusignStatusCron); // Vercel Cron issues GET; same bearer guard
router.post("/webhook/docusign", docusignWebhook);

/* ── CON 04/05 — renewal cron + window data (static paths before "/:id") ── */
router.get("/cron/renewals", renewalCron);
router.post("/cron/renewals", renewalCron); // Vercel Cron issues GET; same CRON_SECRET bearer guard
// CON 05 — 30/60/90/120-day renewal windows for the M13 Operations Dashboard.
router.get("/renewals/windows", ...manage, renewalWindows);

/* ── GET ─────────────────────────────────────────────────────────── */
// CON 01 / 05 / 09 — list + search/filter (client, type, status, renewal window, owner).
router.get("/", ...manage, validateQuery(contractListQuerySchema), listContracts);
// CON 01 / 02 / 06 / 07 — one contract with documents, adjustments, required skills.
router.get("/:id", ...manage, validateParams(idParamSchema), getContract);
// CON 02 — the contract's document repository.
router.get("/:id/documents", ...manage, validateParams(idParamSchema), listContractDocuments);
// CON 06 — mid-contract adjustments.
router.get("/:id/adjustments", ...manage, validateParams(idParamSchema), listContractAdjustments);
// CON 07 — required skills & experience.
router.get("/:id/required-skills", ...manage, validateParams(idParamSchema), getRequiredSkills);
// CON 08 — suitable clinicians (skill match + restriction hard-block + gaps, Step 6).
router.get("/:id/suitable-clinicians", ...manage, validateParams(idParamSchema), getSuitableClinicians);
// CON 09 — finance summary (annual value + adjustment/spend data for the Module 09 dashboard).
router.get("/:id/finance-summary", ...manage, validateParams(idParamSchema), getContractFinanceSummary);
// CON 10 (M04 side) — renewal discussion date + presentation status (read).
router.get("/:id/renewal-presentation", ...manage, validateParams(idParamSchema), getRenewalPresentation);

/* ── POST ────────────────────────────────────────────────────────── */
// CON 01 — create (ops_manager becomes the owner).
router.post("/", ...manage, requireContractManage(), validateBody(createContractSchema), createContract);
// CON 02 — add a repository document.
router.post(
  "/:id/documents",
  ...manage,
  requireContractManage("id"),
  validateParams(idParamSchema),
  validateBody(contractDocumentSchema),
  addContractDocument
);
// CON 02 — log that a user opened a document (who + when).
router.post(
  "/:id/documents/:docRef/access",
  ...manage,
  requireContractManage("id"),
  validateParams(docAccessParams),
  validateBody(contractDocumentAccessSchema),
  logContractDocumentAccess
);
// CON 06 — record a mid-contract adjustment (base contract unchanged).
router.post(
  "/:id/adjustments",
  ...manage,
  requireContractManage("id"),
  validateParams(idParamSchema),
  validateBody(addContractAdjustmentSchema),
  addContractAdjustment
);
// CON 03 — send the contract for DocuSign signature (idempotent; manage + own-only for ops).
router.post(
  "/:id/send-for-signature",
  ...manage,
  requireContractManage("id"),
  validateParams(idParamSchema),
  validateBody(sendForSignatureSchema),
  sendForSignature
);
// CON 04 (A-pt5) — approve a renewal, then send via the DocuSign seam (auto-send only AFTER approval).
router.post(
  "/:id/renewal/approve",
  ...manage,
  requireContractManage("id"),
  validateParams(idParamSchema),
  validateBody(approveRenewalSchema),
  approveRenewal
);

/* ── PUT ─────────────────────────────────────────────────────────── */
// CON 01 — edit.
router.put(
  "/:id",
  ...manage,
  requireContractManage("id"),
  validateParams(idParamSchema),
  validateBody(updateContractSchema),
  updateContract
);
// CON 07 — set required skills.
router.put(
  "/:id/required-skills",
  ...manage,
  requireContractManage("id"),
  validateParams(idParamSchema),
  validateBody(setContractRequiredSkillsSchema),
  setRequiredSkills
);
// CON 10 (M04 side) — set renewal discussion date + presentation status.
router.put(
  "/:id/renewal-presentation",
  ...manage,
  requireContractManage("id"),
  validateParams(idParamSchema),
  validateBody(renewalPresentationSchema),
  setRenewalPresentation
);
// CON 08 — manually record assigned clinicians (A-pt10; M05 bookings later).
router.put(
  "/:id/assigned-clinicians",
  ...manage,
  requireContractManage("id"),
  validateParams(idParamSchema),
  validateBody(setAssignedCliniciansSchema),
  setAssignedClinicians
);

/* ── DELETE ──────────────────────────────────────────────────────── */
// CON 01 — soft-delete / terminate.
router.delete("/:id", ...manage, requireContractManage("id"), validateParams(idParamSchema), deleteContract);

export default router;
