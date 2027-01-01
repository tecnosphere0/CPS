/**
 * routes/rotaRoutes.js — Rota & Schedule Management
 *
 * Mounted at /api/v1/rota in server.ts (Module 05 §10 pt2). Who may do what: config/rotaConfig ROTA_ROLES.
 * The timesheet endpoints at the end of each group are here until they move to Module 09.
 *
 * Endpoints organized: GET → POST → PATCH → DELETE (by resource group)
 * Full Swagger annotations included for all routes
 *
 * Manages monthly rotas, shifts, timesheets, and cover assignments
 */

import { Router, Request, Response, NextFunction } from "express";
import { validateBody, validateParams, validateQuery, idParamSchema, genericListQuerySchema } from "../lib/validation.js";
import { z } from "zod";
import {
  rotaMonthQuerySchema, myRotaQuerySchema, rotaGapsQuerySchema, coverRequestsQuerySchema, rotaRecordsQuerySchema,
  dailyBreakdownQuerySchema, generateRotaSchema, bulkRotaSchema, createShiftSchema, updateShiftSchema, bookCoverSchema,
  gapIdParamSchema, gapCliniciansQuerySchema, coverDashboardQuerySchema, rotaSettingsSchema, confirmedShiftsQuerySchema,
  confirmRotaSchema, confirmShiftsSchema, sendRotaSchema, sendRotaToClientSchema, updateTimesheetEntrySchema, rejectTimesheetSchema,
  checkRestrictedQuerySchema, checkComplianceQuerySchema,
} from "../lib/validation.js";
import { ROTA_ROLES } from "../config/rotaConfig.js";
import { readFile } from "fs/promises";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { verifyToken } from "../middleware/auth.js";
import {
  allowRoles,
  allowClinicianSelfOrRoles,
  blockClinicianOnRota,
} from "../middleware/roleCheck.js";
import {
  getMonthlyRota,
  getClinicianRota,
  getMyRota,
  getRotaById,
  generateMonthlyRotaFromPatterns,
  createBulkShifts,
  createShift,
  updateShift,
  deleteShift,
  assignCover,
  getTimesheetForMonth,
  upsertTimesheetEntryForShift,
  updateTimesheetEntry,
  submitTimesheet,
  getPendingTimesheets,
  getTimesheetDetail,
  getClinicianTimesheetForAdmin,
  approveTimesheet,
  rejectTimesheet,
  checkRestrictedClinicianEntry,
  checkMandatoryComplianceEntry,
  seedShiftsFromJson,
} from "../controllers/rotaController.js";
import {
  confirmClientShifts, confirmRota, getConfirmedShifts, getDailyBreakdown, getMonthStatus, getRotaClinicians, getRotaConfirmations, getRotaPractices, getRotaSends,
  getRotaSettings, monthlySendCron, saveRotaSettings, sendRotaToClient, sendRotaToClients,
} from "../controllers/rotaMonthController.js";
import { gapDetectionCron, getCoverDashboard, getCoverTracker, getGapClinicians, getGapTracker } from "../controllers/rotaGapController.js";

const router: Router = Router();

/* The scheduler calls these with CRON_SECRET, not with a login (Vercel Cron sends a GET). */
router.get("/cron/gaps", gapDetectionCron);
router.post("/cron/gaps", gapDetectionCron);
router.get("/cron/send", monthlySendCron);
router.post("/cron/send", monthlySendCron);
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

/* ─────────────────────────────────────────────────────────── */
/* ROLE-BASED MIDDLEWARE GROUPS                                */
/* ─────────────────────────────────────────────────────────── */

const allow = (roles: string[]) => [verifyToken, blockClinicianOnRota, allowRoles(...roles)];

const viewer = allow(ROTA_ROLES.view);
const generator = allow(ROTA_ROLES.generate);
const editor = allow(ROTA_ROLES.edit);
const confirmer = allow(ROTA_ROLES.confirm);
const sender = allow(ROTA_ROLES.send);
const remover = allow(ROTA_ROLES.remove);
const breakdownViewer = allow(ROTA_ROLES.dailyBreakdown);
const gapViewer = allow(ROTA_ROLES.gaps);
const settingsOwner = allow(ROTA_ROLES.settings);

const clinicianOnly = [verifyToken, allowRoles("clinician")];

const adminTimesheets = [
  verifyToken,
  allowRoles("super_admin", "ops_manager", "finance"),
];

const timesheetApprovers = [verifyToken, allowRoles("super_admin", "ops_manager")];

/* ═════════════════════════════════════════════════════════ */
/* TAG: ROTA MANAGEMENT — GET                                 */
/* ═════════════════════════════════════════════════════════ */

/**
 * @swagger
 * /api/v1/rota:
 *   get:
 *     tags:
 *       - Rota Management
 *     summary: Get monthly rota
 *     description: Retrieve rota for a specific month with all shifts and assignments
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: month
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 12
 *         required: true
 *       - in: query
 *         name: year
 *         schema:
 *           type: integer
 *       - in: query
 *         name: clientId
 *         schema:
 *           type: string
 *           format: uuid
 *       - in: query
 *         name: departmentId
 *         schema:
 *           type: string
 *           format: uuid
 *     responses:
 *       200:
 *         description: Monthly rota retrieved
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 month:
 *                   type: integer
 *                 year:
 *                   type: integer
 *                 shifts:
 *                   type: array
 *                   items:
 *                     $ref: '#/components/schemas/Shift'
 *                 summary:
 *                   type: object
 *                   properties:
 *                     totalShifts:
 *                       type: integer
 *                     filledShifts:
 *                       type: integer
 *                     gapShifts:
 *                       type: integer
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Insufficient permissions
 */
router.get("/", ...viewer, validateQuery(rotaMonthQuerySchema), getMonthlyRota);

/**
 * @swagger
 * /api/v1/rota/gaps:
 *   get:
 *     tags:
 *       - Rota Management
 *     summary: Get rota gaps
 *     description: Retrieve all unfilled shifts (gaps) requiring cover assignment
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: month
 *         schema:
 *           type: integer
 *       - in: query
 *         name: year
 *         schema:
 *           type: integer
 *       - in: query
 *         name: clientId
 *         schema:
 *           type: string
 *           format: uuid
 *       - in: query
 *         name: priority
 *         schema:
 *           type: string
 *           enum: [urgent, high, medium, low]
 *     responses:
 *       200:
 *         description: Rota gaps retrieved
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/RotaGap'
 *       401:
 *         description: Unauthorized
 */
router.get("/gaps", ...gapViewer, validateQuery(rotaGapsQuerySchema), getGapTracker);

/**
 * @swagger
 * /api/v1/rota/gaps/{id}/clinicians:
 *   get:
 *     tags: [Cover Management]
 *     summary: The clinicians who can fill a gap
 *     description: The cover search of Module 03 for the day and times of the gap, without anyone who is restricted there, busy or on leave
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string } }
 *       - { in: query, name: available_only, schema: { type: boolean, default: true } }
 *       - { in: query, name: system, schema: { type: string } }
 *       - { in: query, name: type, schema: { type: string } }
 *       - { in: query, name: cppe, schema: { type: string, enum: [enrolled, completed, exempt] } }
 *       - { in: query, name: workstream, schema: { type: string } }
 *       - { in: query, name: competency, schema: { type: string } }
 *     responses:
 *       200: { description: Clinicians }
 *       403: { description: Insufficient permissions, or not the caller's own client }
 *       404: { description: Gap not found }
 */
router.get("/gaps/:id/clinicians", ...editor, validateParams(gapIdParamSchema), validateQuery(gapCliniciansQuerySchema), getGapClinicians);

/**
 * @swagger
 * /api/v1/rota/cover-dashboard:
 *   get:
 *     tags: [Cover Management]
 *     summary: Hours needed and filled, in total and per ops manager
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: window, schema: { type: string, enum: [1m, 6w, 2m, 3m], default: 1m } }
 *       - { in: query, name: month, schema: { type: integer } }
 *       - { in: query, name: year, schema: { type: integer } }
 *       - { in: query, name: ops_manager, description: The id of one, or "unassigned", schema: { type: string } }
 *     responses:
 *       200: { description: Cover figures }
 */
router.get("/cover-dashboard", ...gapViewer, validateQuery(coverDashboardQuerySchema), getCoverDashboard);

/**
 * @swagger
 * /api/v1/rota/month-status:
 *   get:
 *     tags: [Rota Distribution]
 *     summary: Per client, what was confirmed and sent for a month
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: month, required: true, schema: { type: integer } }
 *       - { in: query, name: year, required: true, schema: { type: integer } }
 *     responses:
 *       200: { description: Clients }
 */
router.get("/month-status", ...viewer, validateQuery(rotaMonthQuerySchema), getMonthStatus);

/**
 * @swagger
 * /api/v1/rota/settings:
 *   get:
 *     tags: [Rota Distribution]
 *     summary: The day of the month on which the rota of the next month is sent
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Settings }
 *   put:
 *     tags: [Rota Distribution]
 *     summary: Set the send day (super_admin); null turns automatic sending off
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Saved }
 */
router.get("/settings", ...viewer, getRotaSettings);
router.put("/settings", ...settingsOwner, validateBody(rotaSettingsSchema), saveRotaSettings);

/**
 * @swagger
 * /api/v1/rota/confirmed-shifts:
 *   get:
 *     tags: [Timesheets]
 *     summary: Confirmed shifts of a month, to fill in a timesheet from
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: month, required: true, schema: { type: integer } }
 *       - { in: query, name: year, required: true, schema: { type: integer } }
 *       - { in: query, name: clinician_id, description: Ignored for a clinician, who gets their own, schema: { type: string } }
 *     responses:
 *       200: { description: Shifts }
 */
router.get("/confirmed-shifts", verifyToken, allowRoles("super_admin", "ops_manager", "finance", "clinician"), validateQuery(confirmedShiftsQuerySchema), getConfirmedShifts);

/**
 * @swagger
 * /api/v1/rota/practices:
 *   get:
 *     tags:
 *       - Rota Management
 *     summary: Practices to pick from when a shift is added
 *     description: Id, name, ODS code, clinical system and PCN of every active practice
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: List of practices
 *       403:
 *         description: Forbidden
 */
router.get("/practices", ...viewer, getRotaPractices);

/**
 * @swagger
 * /api/v1/rota/clinicians:
 *   get:
 *     tags:
 *       - Rota Management
 *     summary: Clinicians to pick from in the shift form and the diary
 *     description: Id, name, type and contract type of every active clinician
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: List of clinicians
 *       403:
 *         description: Forbidden
 */
router.get("/clinicians", ...viewer, getRotaClinicians);

/**
 * @swagger
 * /api/v1/rota/my:
 *   get:
 *     tags:
 *       - My Rota
 *     summary: Get my rota
 *     description: Retrieve current clinician's personal rota for the month
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: month
 *         schema:
 *           type: integer
 *       - in: query
 *         name: year
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: Clinician's rota retrieved
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/Shift'
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Insufficient permissions (clinician only)
 */
router.get("/my", ...clinicianOnly, validateQuery(myRotaQuerySchema), getMyRota);

/**
 * @swagger
 * /api/v1/rota/clinician/{id}:
 *   get:
 *     tags:
 *       - Rota Management
 *     summary: Get clinician rota
 *     description: Retrieve rota for a specific clinician (self or admin)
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
 *         name: month
 *         schema:
 *           type: integer
 *       - in: query
 *         name: year
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: Clinician rota retrieved
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/Shift'
 *       404:
 *         description: Clinician not found
 *       401:
 *         description: Unauthorized
 */
router.get(
  "/clinician/:id",
  verifyToken,
  allowClinicianSelfOrRoles("id", ...ROTA_ROLES.view),
  validateParams(idParamSchema),
  validateQuery(rotaMonthQuerySchema),
  getClinicianRota
);

/**
 * @swagger
 * /api/v1/rota/shift/{id}:
 *   get:
 *     tags:
 *       - Shift Management
 *     summary: Get shift by ID
 *     description: Retrieve details of a specific shift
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
 *         description: Shift retrieved
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Shift'
 *       404:
 *         description: Shift not found
 *       401:
 *         description: Unauthorized
 */
router.get("/shift/:id", ...viewer, validateParams(idParamSchema), getRotaById);

/**
 * @swagger
 * /api/v1/rota/cover-requests:
 *   get:
 *     tags:
 *       - Cover Management
 *     summary: Get cover requests
 *     description: Retrieve all pending cover requests
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *           enum: [pending, assigned, filled]
 *     responses:
 *       200:
 *         description: Cover requests retrieved
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/CoverRequest'
 *       401:
 *         description: Unauthorized
 */
router.get("/cover-requests", ...gapViewer, validateQuery(coverRequestsQuerySchema), getCoverTracker);

/**
 * @swagger
 * /api/v1/rota/daily-breakdown:
 *   get:
 *     tags:
 *       - Rota Management
 *     summary: Daily breakdown
 *     description: Who is on leave, off sick or on CPPE training on a day, from today up to 3 months ahead. An ops manager gets their own clients' staff only.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: date
 *         schema:
 *           type: string
 *           format: date
 *     responses:
 *       200:
 *         description: Counts and names per kind of absence
 *       400:
 *         description: Date out of range
 *       403:
 *         description: Insufficient permissions
 */
router.get("/daily-breakdown", ...breakdownViewer, validateQuery(dailyBreakdownQuerySchema), getDailyBreakdown);

/**
 * @swagger
 * /api/v1/rota/confirmations:
 *   get:
 *     tags:
 *       - Rota Distribution
 *     summary: Rota confirmations
 *     description: Per client and month, who confirmed the rota and when
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: month
 *         schema:
 *           type: integer
 *       - in: query
 *         name: year
 *         schema:
 *           type: integer
 *       - in: query
 *         name: client_id
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Confirmations
 *       403:
 *         description: Insufficient permissions
 */
router.get("/confirmations", ...viewer, validateQuery(rotaRecordsQuerySchema), getRotaConfirmations);

/**
 * @swagger
 * /api/v1/rota/sends:
 *   get:
 *     tags:
 *       - Rota Distribution
 *     summary: Send history
 *     description: Per client and month, every time the rota was sent, by whom and to whom
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: month
 *         schema:
 *           type: integer
 *       - in: query
 *         name: year
 *         schema:
 *           type: integer
 *       - in: query
 *         name: client_id
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Sends
 *       403:
 *         description: Insufficient permissions
 */
router.get("/sends", ...viewer, validateQuery(rotaRecordsQuerySchema), getRotaSends);

/**
 * @swagger
 * /api/v1/rota/checks/restricted:
 *   get:
 *     tags:
 *       - Compliance Checks
 *     summary: Check restricted clinician entries
 *     description: Verify clinician restrictions and blocked assignments
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: clinicianId
 *         schema:
 *           type: string
 *           format: uuid
 *       - in: query
 *         name: practiceId
 *         schema:
 *           type: string
 *           format: uuid
 *     responses:
 *       200:
 *         description: Restriction check completed
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 blocked:
 *                   type: boolean
 *                 level:
 *                   type: string
 *                   description: practice or pcn, where the restriction is
 *                 reason:
 *                   type: string
 *       401:
 *         description: Unauthorized
 */
router.get(
  "/checks/restricted",
  ...editor, // the reply has the reason of the restriction: only for who makes bookings
  validateQuery(checkRestrictedQuerySchema),
  checkRestrictedClinicianEntry
);

/**
 * @swagger
 * /api/v1/rota/checks/compliance:
 *   get:
 *     tags:
 *       - Compliance Checks
 *     summary: Check the pre-start checklist
 *     description: The catalogue documents marked pre-start required; a booking is only confirmed when none is missing
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: clinicianId
 *         schema:
 *           type: string
 *           format: uuid
 *     responses:
 *       200:
 *         description: Compliance check completed
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 passed:
 *                   type: boolean
 *                 required:
 *                   type: array
 *                   items:
 *                     type: string
 *                 missing:
 *                   type: array
 *                   items:
 *                     type: string
 *       401:
 *         description: Unauthorized
 */
router.get(
  "/checks/compliance",
  ...viewer,
  validateQuery(checkComplianceQuerySchema),
  checkMandatoryComplianceEntry
);

/**
 * @swagger
 * /api/v1/rota/seed-data:
 *   get:
 *     tags:
 *       - Seed Data
 *     summary: Get seed data
 *     description: Retrieve sample shift data for testing and setup
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Seed data loaded
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data:
 *                   type: array
 *                 message:
 *                   type: string
 *       500:
 *         description: Failed to load seed data
 */
router.get("/seed-data", ...generator, async (req: Request, res: Response) => {
  try {
    const seedDataPath = join(__dirname, "../seed-data/shifts.json");
    const seedData = await readFile(seedDataPath, "utf8");
    return res.status(200).json({
      data: JSON.parse(seedData),
      message: "Seed data loaded successfully",
    });
  } catch (error) {
    return res.status(500).json({ message: "Failed to load seed data" });
  }
});

/**
 * @swagger
 * /api/v1/rota/timesheet/my:
 *   get:
 *     tags:
 *       - Timesheet Management
 *     summary: Get my timesheet
 *     description: Retrieve current clinician's timesheet for a specific month
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: month
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 12
 *       - in: query
 *         name: year
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: Timesheet retrieved
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Timesheet'
 *       401:
 *         description: Unauthorized
 */
router.get("/timesheet/my", ...clinicianOnly, validateQuery(genericListQuerySchema), getTimesheetForMonth);

/**
 * @swagger
 * /api/v1/rota/timesheets/pending:
 *   get:
 *     tags:
 *       - Timesheet Approval
 *     summary: Get pending timesheets
 *     description: Retrieve all pending timesheet approvals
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
 *     responses:
 *       200:
 *         description: Pending timesheets retrieved
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/Timesheet'
 *       401:
 *         description: Unauthorized
 */
router.get("/timesheets/pending", ...adminTimesheets, validateQuery(genericListQuerySchema), getPendingTimesheets);

/**
 * @swagger
 * /api/v1/rota/timesheets/clinician/{clinicianId}:
 *   get:
 *     tags:
 *       - Timesheet Approval
 *     summary: Get clinician timesheet (admin)
 *     description: Retrieve timesheet for specific clinician (admin view)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: clinicianId
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *       - in: query
 *         name: month
 *         schema:
 *           type: integer
 *       - in: query
 *         name: year
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: Clinician timesheet retrieved
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Timesheet'
 *       404:
 *         description: Clinician not found
 *       401:
 *         description: Unauthorized
 */
router.get(
  "/timesheets/clinician/:clinicianId",
  ...adminTimesheets,
  validateParams(z.object({ clinicianId: z.string().trim().min(1).max(100) })),
  getClinicianTimesheetForAdmin
);

/**
 * @swagger
 * /api/v1/rota/timesheets/{id}/detail:
 *   get:
 *     tags:
 *       - Timesheet Approval
 *     summary: Get timesheet detail
 *     description: Retrieve detailed timesheet with all entries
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
 *         description: Timesheet detail retrieved
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/TimesheetDetail'
 *       404:
 *         description: Timesheet not found
 *       401:
 *         description: Unauthorized
 */
router.get(
  "/timesheets/:id/detail",
  ...adminTimesheets,
  validateParams(idParamSchema),
  getTimesheetDetail
);

/* ═════════════════════════════════════════════════════════ */
/* TAG: ROTA MANAGEMENT — POST                                */
/* ═════════════════════════════════════════════════════════ */

/**
 * @swagger
 * /api/v1/rota/generate:
 *   post:
 *     tags:
 *       - Rota Management
 *     summary: Generate monthly rota from patterns
 *     description: >
 *       Makes the missing shifts of a month from the base patterns. It never changes a shift that is there, makes none
 *       on bank holidays, for restricted clinicians or at overlapping times, and all are provisional.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - month
 *               - year
 *             properties:
 *               month:
 *                 type: integer
 *                 minimum: 1
 *                 maximum: 12
 *               year:
 *                 type: integer
 *     responses:
 *       201:
 *         description: Rota generated
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 created:
 *                   type: integer
 *                 on_leave:
 *                   type: integer
 *                   description: Of the created shifts, those with the status of approved leave
 *                 skipped:
 *                   type: integer
 *                 skipped_by_reason:
 *                   type: object
 *                 bank_holidays:
 *                   type: array
 *                   items:
 *                     type: object
 *       400:
 *         description: Invalid month or year
 *       409:
 *         description: The bank holidays of that year are not in the calendar
 *       403:
 *         description: Insufficient permissions
 */
router.post("/generate", ...generator, validateBody(generateRotaSchema), generateMonthlyRotaFromPatterns);

/**
 * @swagger
 * /api/v1/rota/bulk:
 *   post:
 *     tags:
 *       - Shift Management
 *     summary: Create bulk shifts
 *     description: Create multiple shifts at once
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - practice_id
 *               - date_from
 *               - date_to
 *             properties:
 *               practice_id:
 *                 type: string
 *               clinician_id:
 *                 type: string
 *                 description: required unless status is gap
 *               date_from:
 *                 type: string
 *                 format: date
 *               date_to:
 *                 type: string
 *                 format: date
 *               days_of_week:
 *                 type: array
 *                 items:
 *                   type: integer
 *               shift_start:
 *                 type: string
 *               shift_end:
 *                 type: string
 *               status:
 *                 type: string
 *     responses:
 *       201:
 *         description: Shifts created
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 created:
 *                   type: integer
 *                 failed:
 *                   type: integer
 *       400:
 *         description: Invalid shift data
 *       403:
 *         description: Insufficient permissions
 */
router.post("/bulk", ...editor, validateBody(bulkRotaSchema), createBulkShifts);

/**
 * @swagger
 * /api/v1/rota/shift:
 *   post:
 *     tags:
 *       - Shift Management
 *     summary: Create shift
 *     description: Create a single shift
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ShiftInput'
 *     responses:
 *       201:
 *         description: Shift created
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Shift'
 *       400:
 *         description: Invalid input
 *       403:
 *         description: Insufficient permissions
 */
router.post("/shift", ...editor, validateBody(createShiftSchema), createShift);

/**
 * @swagger
 * /api/v1/rota/cover:
 *   post:
 *     tags:
 *       - Cover Management
 *     summary: Assign cover
 *     description: Assign clinician to cover a gap shift
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - gapId
 *               - clinicianId
 *             properties:
 *               gapId:
 *                 type: string
 *                 description: id of the gap or of its shift
 *               clinicianId:
 *                 type: string
 *               start_time:
 *                 type: string
 *               end_time:
 *                 type: string
 *               service_code:
 *                 type: string
 *                 enum: [PCN, GP, EA]
 *               cover_reason:
 *                 type: string
 *     responses:
 *       200:
 *         description: Cover assigned
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Shift'
 *       400:
 *         description: Clinician unavailable or restricted
 *       404:
 *         description: Shift not found
 *       403:
 *         description: Insufficient permissions
 */
router.post("/cover", ...editor, validateBody(bookCoverSchema), assignCover);

/**
 * @swagger
 * /api/v1/rota/confirmations:
 *   post:
 *     tags:
 *       - Rota Distribution
 *     summary: Confirm a client's rota for a month
 *     description: An ops manager confirms for their own clients, workforce for any client. A super_admin says which of the two in `by`.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - client_id
 *               - month
 *               - year
 *             properties:
 *               client_id:
 *                 type: string
 *               month:
 *                 type: integer
 *               year:
 *                 type: integer
 *               by:
 *                 type: string
 *                 enum: [ops, workforce]
 *     responses:
 *       200:
 *         description: The confirmation, with is_confirmed once both have confirmed
 *       403:
 *         description: Insufficient permissions or not an own client
 *       404:
 *         description: Client not found
 */
router.post("/confirmations", ...confirmer, validateBody(confirmRotaSchema), confirmRota);

/**
 * @swagger
 * /api/v1/rota/confirm-shifts:
 *   post:
 *     tags:
 *       - Rota
 *     summary: Confirm the provisional shifts of a client's month
 *     description: Each shift goes through the checks of a single confirmation. The ones that fail stay provisional.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [client_id, month, year]
 *             properties:
 *               client_id:
 *                 type: string
 *               month:
 *                 type: integer
 *               year:
 *                 type: integer
 *     responses:
 *       200:
 *         description: How many were confirmed, and not_confirmed with the reason of each other shift
 *       403:
 *         description: Insufficient permissions or not an own client
 *       404:
 *         description: Client not found
 */
router.post("/confirm-shifts", ...confirmer, validateBody(confirmShiftsSchema), confirmClientShifts);

/**
 * @swagger
 * /api/v1/rota/send-to-clients:
 *   post:
 *     tags:
 *       - Rota Distribution
 *     summary: Send the rota to every confirmed client
 *     description: Emails the month as a PDF to the contacts of each client whose rota is confirmed and was not sent yet. The reply lists who was skipped, and why.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - month
 *               - year
 *             properties:
 *               month:
 *                 type: integer
 *               year:
 *                 type: integer
 *               message:
 *                 type: string
 *     responses:
 *       200:
 *         description: Rota sent to clients
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 clientsSent:
 *                   type: integer
 *       400:
 *         description: Invalid month/year
 *       403:
 *         description: Insufficient permissions
 */
router.post("/send-to-clients", ...sender, validateBody(sendRotaSchema), sendRotaToClients);

/**
 * @swagger
 * /api/v1/rota/send/{clientId}:
 *   post:
 *     tags:
 *       - Rota Distribution
 *     summary: Send rota to client
 *     description: Emails a confirmed rota as a PDF to contacts of the client (all of them without `recipients`), and records it in the send history and the contact history. Sent again, it is marked as updated.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: clientId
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
 *               - month
 *               - year
 *               - recipients
 *             properties:
 *               month:
 *                 type: integer
 *               year:
 *                 type: integer
 *               recipients:
 *                 type: array
 *                 description: email addresses of the client's contacts
 *                 items:
 *                   type: string
 *     responses:
 *       200:
 *         description: Rota sent to client
 *       404:
 *         description: Client not found
 *       403:
 *         description: Insufficient permissions
 */
router.post("/send/:clientId", ...sender, validateParams(z.object({ clientId: z.string().trim().min(1).max(100) })), validateBody(sendRotaToClientSchema), sendRotaToClient);

/**
 * @swagger
 * /api/v1/rota/seed-shifts:
 *   post:
 *     tags:
 *       - Seed Data
 *     summary: Seed shifts from JSON
 *     description: Populate system with sample shifts from JSON file
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *     responses:
 *       200:
 *         description: Shifts seeded
 *       500:
 *         description: Seed operation failed
 *       403:
 *         description: Insufficient permissions (super_admin only)
 */
router.post("/seed-shifts", verifyToken, allowRoles("super_admin"), seedShiftsFromJson);

/**
 * @swagger
 * /api/v1/rota/timesheet/shift/{shiftId}:
 *   put:
 *     tags:
 *       - Timesheet Management
 *     summary: Upsert timesheet entry for shift
 *     description: Create or update timesheet entry for a specific shift
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: shiftId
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
 *               actualHours:
 *                 type: number
 *               notes:
 *                 type: string
 *               overtimeHours:
 *                 type: number
 *     responses:
 *       200:
 *         description: Timesheet entry updated
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *       400:
 *         description: Invalid input
 *       404:
 *         description: Shift not found
 *       401:
 *         description: Unauthorized
 */
router.put("/timesheet/shift/:shiftId", ...clinicianOnly, validateParams(z.object({ shiftId: z.string().trim().min(1).max(100) })), validateBody(updateTimesheetEntrySchema), upsertTimesheetEntryForShift);

/**
 * @swagger
 * /api/v1/rota/timesheet/entry/{id}:
 *   put:
 *     tags:
 *       - Timesheet Management
 *     summary: Update timesheet entry
 *     description: Update an existing timesheet entry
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
 *               actualHours:
 *                 type: number
 *               notes:
 *                 type: string
 *     responses:
 *       200:
 *         description: Timesheet entry updated
 *       404:
 *         description: Entry not found
 *       401:
 *         description: Unauthorized
 */
router.put("/timesheet/entry/:id", ...clinicianOnly, validateParams(idParamSchema), validateBody(updateTimesheetEntrySchema), updateTimesheetEntry);

/* ═════════════════════════════════════════════════════════ */
/* TAG: SHIFT MANAGEMENT — PATCH                              */
/* ═════════════════════════════════════════════════════════ */

/**
 * @swagger
 * /api/v1/rota/shift/{id}:
 *   patch:
 *     tags:
 *       - Shift Management
 *     summary: Update shift
 *     description: Update shift details, assignment, or status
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
 *               clinicianId:
 *                 type: string
 *                 format: uuid
 *               startTime:
 *                 type: string
 *                 format: time
 *               endTime:
 *                 type: string
 *                 format: time
 *               notes:
 *                 type: string
 *     responses:
 *       200:
 *         description: Shift updated
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Shift'
 *       400:
 *         description: Invalid input
 *       404:
 *         description: Shift not found
 *       403:
 *         description: Insufficient permissions
 */
router.patch("/shift/:id", ...editor, validateParams(idParamSchema), validateBody(updateShiftSchema), updateShift);

/**
 * @swagger
 * /api/v1/rota/timesheets/{id}/approve:
 *   post:
 *     tags:
 *       - Timesheet Approval
 *     summary: Approve timesheet
 *     description: Approve a submitted timesheet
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
 *               approverNotes:
 *                 type: string
 *     responses:
 *       200:
 *         description: Timesheet approved
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Timesheet'
 *       404:
 *         description: Timesheet not found
 *       403:
 *         description: Insufficient permissions
 */
router.post("/timesheets/:id/approve", ...timesheetApprovers, validateParams(idParamSchema), approveTimesheet);

/**
 * @swagger
 * /api/v1/rota/timesheets/{id}/reject:
 *   post:
 *     tags:
 *       - Timesheet Approval
 *     summary: Reject timesheet
 *     description: Reject a submitted timesheet with feedback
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
 *               - reason
 *             properties:
 *               reason:
 *                 type: string
 *               feedback:
 *                 type: string
 *     responses:
 *       200:
 *         description: Timesheet rejected
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Timesheet'
 *       404:
 *         description: Timesheet not found
 *       403:
 *         description: Insufficient permissions
 */
router.post("/timesheets/:id/reject", ...timesheetApprovers, validateParams(idParamSchema), validateBody(rejectTimesheetSchema), rejectTimesheet);

/**
 * @swagger
 * /api/v1/rota/timesheet/{id}/submit:
 *   post:
 *     tags:
 *       - Timesheet Management
 *     summary: Submit timesheet
 *     description: Submit completed timesheet for approval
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
 *               comment:
 *                 type: string
 *     responses:
 *       200:
 *         description: Timesheet submitted
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Timesheet'
 *       400:
 *         description: Incomplete timesheet data
 *       404:
 *         description: Timesheet not found
 *       401:
 *         description: Unauthorized
 */
router.post("/timesheet/:id/submit", ...clinicianOnly, validateParams(idParamSchema), submitTimesheet);

/* ═════════════════════════════════════════════════════════ */
/* TAG: SHIFT MANAGEMENT — DELETE                             */
/* ═════════════════════════════════════════════════════════ */

/**
 * @swagger
 * /api/v1/rota/shift/{id}:
 *   delete:
 *     tags:
 *       - Shift Management
 *     summary: Delete shift
 *     description: Permanently delete a shift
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
 *         description: Shift deleted
 *       404:
 *         description: Shift not found
 *       403:
 *         description: Insufficient permissions (generator only)
 *       409:
 *         description: Cannot delete - shift is locked or past
 */
router.delete("/shift/:id", ...remover, validateParams(idParamSchema), deleteShift);

/* ─────────────────────────────────────────────────────────── */
/* EXPORT ROUTER                                               */
/* ─────────────────────────────────────────────────────────── */

export default router;