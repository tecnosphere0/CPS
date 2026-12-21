/**
 * routes/contractRoutes.ts — Module 04 (Contract Management) API, mounted at /api/contracts.
 *
 * RBAC (§10 pt13, CONFIRMED 16 Dec): finance has READ-ONLY access to contract records (list, detail,
 * adjustments, finance-summary); ops_manager views all + creates + edits contracts they are
 * responsible for; director views all + approves renewals only (no create/edit/delete); super_admin
 * everything; compliance_training/workforce/clinician have no access. See the role groups below.
 * Every input is Zod-validated before the handler (AUTH 14).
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

// §10 pt13 role groups (CONFIRMED 16 Dec):
//   readAll   — contract RECORDS (list, detail, mid-contract changes, value/spend): finance is
//               read-only here alongside the management roles.
//   readManage— management/clinical reads (documents, skills, suitability, renewal tracking): no finance.
//   create    — super_admin + ops_manager (director cannot create).
//   write     — super_admin + ops_manager, scoped by requireContractManage (ops: responsible-only).
//   approve   — renewal approval: super_admin + director only.
// compliance_training / workforce / clinician are excluded everywhere → 403.
const readAll    = [verifyToken, allowRoles("super_admin", "director", "ops_manager", "finance")];
const readManage = [verifyToken, allowRoles("super_admin", "director", "ops_manager")];
const create     = [verifyToken, allowRoles("super_admin", "ops_manager")];
const write      = [verifyToken, allowRoles("super_admin", "ops_manager")];
const approve    = [verifyToken, allowRoles("super_admin", "director")];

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
router.get("/renewals/windows", ...readManage, renewalWindows);

/* ── GET ─────────────────────────────────────────────────────────── */
// CON 01 / 05 / 09 — list + search/filter (finance read-only; ops view all).
router.get("/", ...readAll, validateQuery(contractListQuerySchema), listContracts);
// CON 01 / 02 / 06 / 07 — one contract with documents, adjustments, required skills.
router.get("/:id", ...readAll, validateParams(idParamSchema), getContract);
// CON 02 — the contract's document repository (management only).
router.get("/:id/documents", ...readManage, validateParams(idParamSchema), listContractDocuments);
// CON 06 — mid-contract adjustments (a contract record; finance reads).
router.get("/:id/adjustments", ...readAll, validateParams(idParamSchema), listContractAdjustments);
// CON 07 — required skills & experience (management only).
router.get("/:id/required-skills", ...readManage, validateParams(idParamSchema), getRequiredSkills);
// CON 08 — suitable clinicians (management only).
router.get("/:id/suitable-clinicians", ...readManage, validateParams(idParamSchema), getSuitableClinicians);
// CON 09 — finance summary (value/spend; finance reads).
router.get("/:id/finance-summary", ...readAll, validateParams(idParamSchema), getContractFinanceSummary);
// CON 10 (M04 side) — renewal discussion date + presentation status (management only).
router.get("/:id/renewal-presentation", ...readManage, validateParams(idParamSchema), getRenewalPresentation);

/* ── POST ────────────────────────────────────────────────────────── */
// CON 01 — create (super_admin + ops_manager; director cannot create).
router.post("/", ...create, validateBody(createContractSchema), createContract);
// CON 02 — add a repository document.
router.post(
  "/:id/documents",
  ...write,
  requireContractManage("id"),
  validateParams(idParamSchema),
  validateBody(contractDocumentSchema),
  addContractDocument
);
// CON 02 — log that a user opened a document (who + when).
router.post(
  "/:id/documents/:docRef/access",
  ...write,
  requireContractManage("id"),
  validateParams(docAccessParams),
  validateBody(contractDocumentAccessSchema),
  logContractDocumentAccess
);
// CON 06 — record a mid-contract adjustment (base contract unchanged).
router.post(
  "/:id/adjustments",
  ...write,
  requireContractManage("id"),
  validateParams(idParamSchema),
  validateBody(addContractAdjustmentSchema),
  addContractAdjustment
);
// CON 03 — send the contract for DocuSign signature (idempotent; responsible ops + super_admin).
router.post(
  "/:id/send-for-signature",
  ...write,
  requireContractManage("id"),
  validateParams(idParamSchema),
  validateBody(sendForSignatureSchema),
  sendForSignature
);
// CON 04 (A-pt5) — approve a renewal (super_admin + director; §10 pt13), then send via the seam.
router.post(
  "/:id/renewal/approve",
  ...approve,
  validateParams(idParamSchema),
  validateBody(approveRenewalSchema),
  approveRenewal
);

/* ── PUT ─────────────────────────────────────────────────────────── */
// CON 01 — edit (responsible ops + super_admin; director cannot edit).
router.put(
  "/:id",
  ...write,
  requireContractManage("id"),
  validateParams(idParamSchema),
  validateBody(updateContractSchema),
  updateContract
);
// CON 07 — set required skills.
router.put(
  "/:id/required-skills",
  ...write,
  requireContractManage("id"),
  validateParams(idParamSchema),
  validateBody(setContractRequiredSkillsSchema),
  setRequiredSkills
);
// CON 10 (M04 side) — set renewal discussion date + presentation status.
router.put(
  "/:id/renewal-presentation",
  ...write,
  requireContractManage("id"),
  validateParams(idParamSchema),
  validateBody(renewalPresentationSchema),
  setRenewalPresentation
);
// CON 08 — manually record assigned clinicians (A-pt10; M05 bookings later).
router.put(
  "/:id/assigned-clinicians",
  ...write,
  requireContractManage("id"),
  validateParams(idParamSchema),
  validateBody(setAssignedCliniciansSchema),
  setAssignedClinicians
);

/* ── DELETE ──────────────────────────────────────────────────────── */
// CON 01 — soft-delete / terminate (responsible ops + super_admin).
router.delete("/:id", ...write, requireContractManage("id"), validateParams(idParamSchema), deleteContract);

export default router;
