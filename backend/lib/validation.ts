/**
 * lib/validation.ts
 *
 * Zod schema definitions and validation middleware for Module 01 routes.
 * Enforces strict input validation and sanitization prior to any database operation.
 */

import { z } from "zod";
import { Request, Response, NextFunction } from "express";
import { findUnknownPlaceholders } from "./mergeFields.js";
import { validateDocumentFile } from "./documentPolicy.js";
import { isUuid, toDateColumn } from "./tableStore.js";
import { CPPE_PROGRESS, CPPE_STATUSES } from "./cppe.js";
import { COMPLIANCE_BULK_MAX_FILES } from "../config/clinicianConfig.js";

// ─── AUTH SCHEMAS ────────────────────────────────────────────────────────────
export const loginSchema = z.object({
  email: z.string().trim().email("Invalid email address").toLowerCase(),
  password: z.string().min(1, "Password is required"),
  recaptchaToken: z.string().optional(),
  rememberMe: z.boolean().optional(),
});

export const forgotPasswordSchema = z.object({
  email: z.string().trim().email("Invalid email address").toLowerCase(),
  recaptchaToken: z.string().optional(),
});

export const resetPasswordSchema = z.object({
  token: z.string().min(10, "Valid reset token is required"),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters long")
    .regex(/[A-Z]/, "Password must contain at least one uppercase letter")
    .regex(/[a-z]/, "Password must contain at least one lowercase letter")
    .regex(/[0-9]/, "Password must contain at least one digit")
    .regex(/[^A-Za-z0-9]/, "Password must contain at least one special character"),
});

export const passwordPolicySchema = z
  .string()
  .min(8, "Password must be at least 8 characters long")
  .regex(/[A-Z]/, "Password must contain at least one uppercase letter")
  .regex(/[a-z]/, "Password must contain at least one lowercase letter")
  .regex(/[0-9]/, "Password must contain at least one digit")
  .regex(/[^A-Za-z0-9]/, "Password must contain at least one special character");

export const setPasswordSchema = resetPasswordSchema;

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().optional(),
    oldPassword: z.string().optional(),
    newPassword: passwordPolicySchema,
  })
  .refine((data) => data.currentPassword || data.oldPassword, {
    message: "Current password is required",
    path: ["currentPassword"],
  });

export const createUserSchema = z.object({
  email: z.string().trim().email("Invalid email address").toLowerCase(),
  password: passwordPolicySchema.optional(),
  role: z.enum([
    "super_admin",
    "director",
    "ops_manager",
    "finance",
    "compliance_training",
    "training",
    "workforce",
    "clinician",
  ]),
  fullName: z.string().min(1, "Full name is required").trim().optional(),
  name: z.string().min(1, "Name is required").trim().optional(),
  phone: z.string().optional(),
  department: z.string().optional(),
  jobTitle: z.string().optional(),
  linkedClinicianId: z.string().nullable().optional(),
  clinicianId: z.string().nullable().optional(),
  clinician_id: z.string().nullable().optional(),
});

export const updateUserSchema = z.object({
  name: z.string().min(1).optional(),
  fullName: z.string().min(1).optional(),
  email: z.string().trim().email("Invalid email address").toLowerCase().optional(),
  role: z.enum([
    "super_admin",
    "director",
    "ops_manager",
    "finance",
    "compliance_training",
    "training",
    "workforce",
    "clinician",
  ]).optional(),
  isActive: z.boolean().optional(),
  password: passwordPolicySchema.optional(),
  linkedClinicianId: z.string().nullable().optional(),
  clinicianId: z.string().nullable().optional(),
  clinician_id: z.string().nullable().optional(),
});

export const adminResetPasswordSchema = z.object({
  password: passwordPolicySchema,
});

export const idParamSchema = z.object({
  id: z.string().trim().min(1, "ID is required").max(100),
});

export const logIdParamSchema = z.object({
  logId: z.string().trim().min(1, "logId is required").max(100),
});

export const entityParamsSchema = z.object({
  entityType: z.string().trim().min(1).max(50),
  entityId: z.string().trim().min(1).max(100),
}).passthrough();

export const genericListQuerySchema = z.object({
  page: z.string().trim().max(20).optional(),
  limit: z.string().trim().max(20).optional(),
  search: z.string().trim().max(255).optional(),
  status: z.string().trim().max(50).optional(),
  clinicianId: z.string().trim().max(100).optional(),
  practiceId: z.string().trim().max(100).optional(),
  pcnId: z.string().trim().max(100).optional(),
  entityType: z.string().trim().max(50).optional(),
  month: z.string().trim().max(20).optional(),
  year: z.string().trim().max(20).optional(),
  startDate: z.string().trim().max(50).optional(),
  endDate: z.string().trim().max(50).optional(),
  type: z.string().trim().max(100).optional(),
  role: z.string().trim().max(100).optional(),
  active: z.string().trim().max(20).optional(),
  export: z.string().trim().max(20).optional(),
  sort: z.string().trim().max(50).optional(),
  order: z.string().trim().max(20).optional(),
  format: z.string().trim().max(20).optional(),
  code: z.string().trim().max(255).optional(),
}).passthrough();

export const userFilterQuerySchema = z.object({
  role: z.string().optional(),
  isActive: z.string().optional(),
  department: z.string().optional(),
});

export const refreshTokenSchema = z.object({
  refreshToken: z.string().min(1, "Refresh token is required"),
});

export const auditQuerySchema = z.object({
  page: z.string().regex(/^\d+$/).optional(),
  limit: z.string().regex(/^\d+$/).optional(),
  action: z.string().optional(),
  resource: z.string().optional(),
  userId: z.string().optional(),
  dateFrom: z.string().optional(),
  dateTo: z.string().optional(),
  entity: z.string().optional(),
  user: z.string().optional(),
  startDate: z.string().optional(),
  endDate: z.string().optional(),
  status: z.string().optional(),
});

// ─── VALIDATION MIDDLEWARE ───────────────────────────────────────────────────
export const validateBody = (schema: z.ZodSchema) => {
  const middleware = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = await schema.parseAsync(req.body);
      req.body = parsed;
      next();
    } catch (err: any) {
      if (err instanceof z.ZodError || (err && (err.issues || err.errors))) {
        const issues = (err as any).issues || (err as any).errors || [];
        return res.status(400).json({
          status: "error",
          code: "VALIDATION_ERROR",
          message: "Request validation failed",
          errors: issues.map((e: any) => ({
            field: Array.isArray(e.path) ? e.path.join(".") : String(e.path || ""),
            message: e.message,
          })),
        });
      }
      return res.status(400).json({ status: "error", message: "Invalid request payload" });
    }
  };
  (middleware as any)._validationType = "body";
  return middleware;
};

export const validateParams = (schema: z.ZodSchema) => {
  const middleware = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = await schema.parseAsync(req.params);
      req.params = parsed as any;
      next();
    } catch (err: any) {
      if (err instanceof z.ZodError || (err && (err.issues || err.errors))) {
        const issues = (err as any).issues || (err as any).errors || [];
        return res.status(400).json({
          status: "error",
          code: "VALIDATION_ERROR",
          message: "URL parameters validation failed",
          errors: issues.map((e: any) => ({
            field: Array.isArray(e.path) ? e.path.join(".") : String(e.path || ""),
            message: e.message,
          })),
        });
      }
      return res.status(400).json({ status: "error", message: "Invalid URL parameters" });
    }
  };
  (middleware as any)._validationType = "params";
  return middleware;
};

export const validateQuery = (schema: z.ZodSchema) => {
  const middleware = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = await schema.parseAsync(req.query);
      req.query = parsed as any;
      next();
    } catch (err: any) {
      if (err instanceof z.ZodError || (err && (err.issues || err.errors))) {
        const issues = (err as any).issues || (err as any).errors || [];
        return res.status(400).json({
          status: "error",
          code: "VALIDATION_ERROR",
          message: "Query parameters validation failed",
          errors: issues.map((e: any) => ({
            field: Array.isArray(e.path) ? e.path.join(".") : String(e.path || ""),
            message: e.message,
          })),
        });
      }
      return res.status(400).json({ status: "error", message: "Invalid query parameters" });
    }
  };
  (middleware as any)._validationType = "query";
  return middleware;
};


// ─── BATCH A: CLINICIANS, ROTA, LEAVES, TIMESHEETS, ETC. ─────────────────────

export const createBasePatternSchema = z.object({
  clinician_id: z.string().trim().min(1, "clinician_id is required").max(100),
  surgery_id: z.string().trim().min(1, "surgery_id is required").max(100),
  day_of_week: z.union([z.number().int().min(0).max(6), z.array(z.number().int().min(0).max(6))]),
  start_time: z.string().trim().min(1, "start_time is required").max(50),
  end_time: z.string().trim().min(1, "end_time is required").max(50),
  expected_hours: z.union([z.number(), z.string()]).optional(),
  contract_type: z.string().trim().max(50).optional(),
  effective_from: z.string().trim().min(1).max(50).optional(),
  effective_to: z.string().trim().max(50).nullable().optional(),
  is_active: z.boolean().optional(),
});

export const updateBasePatternSchema = z.object({
  clinician_id: z.string().trim().min(1).max(100).optional(),
  surgery_id: z.string().trim().min(1).max(100).optional(),
  day_of_week: z.union([z.number().int().min(0).max(6), z.array(z.number().int().min(0).max(6))]).optional(),
  start_time: z.string().trim().min(1).max(50).optional(),
  end_time: z.string().trim().min(1).max(50).optional(),
  expected_hours: z.union([z.number(), z.string()]).optional(),
  contract_type: z.string().trim().max(50).optional(),
  effective_from: z.string().trim().max(50).optional(),
  effective_to: z.string().trim().max(50).nullable().optional(),
  is_active: z.boolean().optional(),
});

export const addRestrictedClientSchema = z.object({
  entityType: z.enum(["practice", "pcn", "surgery"]).optional(),
  entityId: z.string().trim().min(1, "entityId is required").max(100),
  reason: z.string().trim().max(500).optional(),
  notes: z.string().trim().max(2000).optional(),
});

export const createCoverRequestSchema = z.object({
  shift_id: z.string().trim().max(100).optional(),
  date: z.string().trim().max(50).optional(),
  start_time: z.string().trim().max(50).optional(),
  end_time: z.string().trim().max(50).optional(),
  surgery_id: z.string().trim().max(100).optional(),
  practice_id: z.string().trim().max(100).optional(),
  reason: z.string().trim().max(500).optional(),
  notes: z.string().trim().max(2000).optional(),
  status: z.string().trim().max(50).optional(),
  hourly_rate: z.union([z.number(), z.string()]).optional(),
});

export const assignCoverRequestSchema = z.object({
  clinician_id: z.string().trim().min(1).max(100).optional(),
  assigned_to: z.string().trim().min(1).max(100).optional(),
}).refine(d => d.clinician_id || d.assigned_to, {
  message: "clinician_id or assigned_to is required",
});

export const updateCoverStatusSchema = z.object({
  status: z.string().trim().min(1, "status is required").max(50),
});

export const clockInSchema = z.object({
  planned_hours: z.union([z.number(), z.string()]).optional(),
  notes: z.string().trim().max(2000).optional(),
});

export const clockOutSchema = z.object({
  notes: z.string().trim().max(2000).optional(),
}).optional();

export const upsertEnterMyHoursSchema = z.object({
  entryId: z.string().trim().max(100).optional(),
  practiceId: z.string().trim().max(100).optional(),
  practiceName: z.string().trim().max(255).optional(),
  pcn: z.string().trim().max(255).optional(),
  assignedShiftRef: z.string().trim().max(100).optional(),
  shiftId: z.string().trim().min(1, "shiftId is required").max(100),
  dateWorked: z.string().trim().min(1, "dateWorked is required").max(50),
  startTime: z.string().trim().min(1, "startTime is required").max(50),
  endTime: z.string().trim().min(1, "endTime is required").max(50),
  breakDurationMinutes: z.union([z.number(), z.string()]).optional(),
  notes: z.string().trim().max(2000).optional(),
  month: z.union([z.number(), z.string()]).optional(),
  year: z.union([z.number(), z.string()]).optional(),
});

export const submitEnterMyHoursSchema = z.object({
  month: z.union([z.number(), z.string().regex(/^\d+$/)]).transform(v => Number(v)),
  year: z.union([z.number(), z.string().regex(/^\d+$/)]).transform(v => Number(v)),
});

export const reviewEnterMyHoursSchema = z.object({
  action: z.enum(["approve", "reject"]),
  reason: z.string().trim().max(1000).optional(),
}).refine(d => d.action !== "reject" || (d.reason && d.reason.trim().length > 0), {
  message: "reason is required for rejection",
  path: ["reason"],
});

export const bulkReviewEnterMyHoursSchema = z.object({
  clinicianId: z.string().trim().min(1, "clinicianId is required").max(100),
  month: z.union([z.number(), z.string().regex(/^\d+$/)]).transform(v => Number(v)),
  year: z.union([z.number(), z.string().regex(/^\d+$/)]).transform(v => Number(v)),
  action: z.enum(["approve", "reject"]),
  reason: z.string().trim().max(1000).optional(),
}).refine(d => d.action !== "reject" || (d.reason && d.reason.trim().length > 0), {
  message: "reason is required for rejection",
  path: ["reason"],
});

export const submitTimesheetSchema = z.object({
  timesheetId: z.string().trim().max(100).optional(),
  timesheet_id: z.string().trim().max(100).optional(),
  month: z.union([z.number(), z.string().regex(/^\d+$/)]).optional(),
  year: z.union([z.number(), z.string().regex(/^\d+$/)]).optional(),
});

export const rejectTimesheetSchema = z.object({
  rejection_reason: z.string().trim().max(1000).optional(),
  reason: z.string().trim().max(1000).optional(),
}).refine(d => (d.rejection_reason && d.rejection_reason.trim().length > 0) || (d.reason && d.reason.trim().length > 0), {
  message: "Rejection reason required",
  path: ["rejection_reason"],
});

export const updateTimesheetEntrySchema = z.object({
  start_time: z.string().trim().max(50).optional(),
  end_time: z.string().trim().max(50).optional(),
  actual_hours: z.union([z.number(), z.string()]).optional(),
  notes: z.string().trim().max(2000).optional(),
  is_cover: z.boolean().optional(),
  project_code: z.string().trim().max(50).optional(),
  service_code: z.string().trim().max(50).optional(),
  surgery_id: z.string().trim().max(100).optional(),
});

export const adminReviewTimesheetSchema = z.object({
  action: z.string().trim().min(1, "action is required").max(50),
  notes: z.string().trim().max(2000).optional(),
});

export const reviewLeaveSchema = z.object({
  action: z.enum(["approve", "reject"]),
  rejectionReason: z.string().trim().max(1000).optional(),
  reason: z.string().trim().max(1000).optional(),
  notes: z.string().trim().max(2000).optional(),
});

export const generateRotaSchema = z.object({
  month: z.union([z.number(), z.string().regex(/^\d+$/)]).transform(v => Number(v)),
  year: z.union([z.number(), z.string().regex(/^\d+$/)]).transform(v => Number(v)),
});

export const createShiftSchema = z.object({
  practice_id: z.string().trim().min(1, "practice_id is required").max(100),
  date: z.string().trim().min(1, "date is required").max(50),
  clinician_id: z.string().trim().max(100).nullable().optional(),
  client_id: z.string().trim().max(100).nullable().optional(),
  day_of_week: z.union([z.number(), z.string()]).nullable().optional(),
  start_time: z.string().trim().max(50).nullable().optional(),
  end_time: z.string().trim().max(50).nullable().optional(),
  hours: z.union([z.number(), z.string()]).nullable().optional(),
  hourly_rate: z.union([z.number(), z.string()]).nullable().optional(),
  clinical_system: z.string().trim().max(100).nullable().optional(),
  status: z.string().trim().max(50).optional(),
  is_cover: z.union([z.boolean(), z.string()]).optional(),
  project_code: z.string().trim().max(50).nullable().optional(),
  service_code: z.string().trim().max(50).nullable().optional(),
  cover_reason: z.string().trim().max(500).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  workstreams_notes: z.string().trim().max(2000).nullable().optional(),
});

export const updateShiftSchema = z.object({
  clinician_id: z.string().trim().max(100).nullable().optional(),
  practice_id: z.string().trim().max(100).optional(),
  surgery_id: z.string().trim().max(100).optional(),
  date: z.string().trim().max(50).optional(),
  shift_date: z.string().trim().max(50).optional(),
  status: z.string().trim().max(50).optional(),
  shift_type: z.string().trim().max(50).optional(),
  start_time: z.string().trim().max(50).optional(),
  end_time: z.string().trim().max(50).optional(),
  hours: z.union([z.number(), z.string()]).optional(),
  hourly_rate: z.union([z.number(), z.string()]).nullable().optional(),
  clinical_system: z.string().trim().max(100).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});

export const bulkRotaSchema = z.object({
  shifts: z.array(z.record(z.string(), z.any())).optional(),
  entries: z.array(z.record(z.string(), z.any())).optional(),
  month: z.union([z.number(), z.string()]).optional(),
  year: z.union([z.number(), z.string()]).optional(),
  practice_id: z.string().trim().max(100).optional(),
  clinician_id: z.string().trim().max(100).optional(),
  start_date: z.string().trim().max(50).optional(),
  end_date: z.string().trim().max(50).optional(),
  days: z.array(z.any()).optional(),
  shift_start: z.string().trim().max(50).optional(),
  shift_end: z.string().trim().max(50).optional(),
  total_hours: z.union([z.number(), z.string()]).optional(),
  hourly_rate: z.union([z.number(), z.string()]).optional(),
  status: z.string().trim().max(50).optional(),
});

export const sendRotaSchema = z.object({
  month: z.union([z.number(), z.string()]).optional(),
  year: z.union([z.number(), z.string()]).optional(),
});

export const setAvailabilitySchema = z.object({
  availability: z.object({
    days:  z.array(z.string().trim().max(10)).optional(),
    hours: z.union([z.number(), z.string()]).optional(),
    // §10 pt9 (review #8) — per-day time ranges, provisional shape.
    ranges: z.array(z.object({
      day:  z.string().trim().max(10),
      from: z.string().trim().max(5).optional(),
      to:   z.string().trim().max(5).optional(),
    })).optional(),
    notes: z.string().trim().max(1000).optional(),
  }).passthrough().optional(),
}).passthrough();

export const createClinicianSchema = z.object({
  fullName: z.string().trim().min(1).max(255).optional(),
  name: z.string().trim().min(1).max(255).optional(),
  email: z.string().trim().email("Invalid email address").max(255).toLowerCase(),
  clinicianType: z.string().trim().max(100).optional(),
  contractType: z.string().trim().max(100).optional(),
  phone: z.string().trim().max(50).optional(),
  banding: z.string().trim().max(50).optional(),
  dailyRate: z.union([z.number(), z.string()]).optional(),
  hourlyRate: z.union([z.number(), z.string()]).optional(),
  isActive: z.boolean().optional(),
  gphcNumber: z.string().trim().max(100).optional(),
  dbsNumber: z.string().trim().max(100).optional(),
  indemnityNumber: z.string().trim().max(100).optional(),
  // CLN 01 — optionally provision a linked login account (role clinician) on create.
  // Previously these were stripped by validateBody, silently disabling the create-login flow.
  createLogin: z.union([z.boolean(), z.string()]).optional(),
  loginPassword: passwordPolicySchema.optional(),
}).refine(d => d.fullName || d.name, {
  message: "Full name is required",
  path: ["fullName"],
});

export const updateClinicianSchema = z.object({
  fullName: z.string().trim().max(255).optional(),
  name: z.string().trim().max(255).optional(),
  email: z.string().trim().email("Invalid email address").max(255).toLowerCase().optional(),
  clinicianType: z.string().trim().max(100).optional(),
  contractType: z.string().trim().max(100).optional(),
  phone: z.string().trim().max(50).optional(),
  banding: z.string().trim().max(50).optional(),
  dailyRate: z.union([z.number(), z.string()]).optional(),
  hourlyRate: z.union([z.number(), z.string()]).optional(),
  isActive: z.boolean().optional(),
  gphcNumber: z.string().trim().max(100).optional(),
  dbsNumber: z.string().trim().max(100).optional(),
  indemnityNumber: z.string().trim().max(100).optional(),
  smartcardRequired: z.boolean().optional(),
  smartcardIssued: z.boolean().optional(),
  profileNotes: z.string().trim().max(2000).optional(),
});

export const addClinicianLeaveSchema = z.object({
  startDate: z.string().trim().min(1, "startDate is required").max(50),
  endDate: z.string().trim().max(50).optional(),
  days: z.union([z.number(), z.string()]).optional(),
  leaveType: z.string().trim().max(50).optional(),
  contract: z.string().trim().max(50).optional(),
  contractType: z.string().trim().max(50).optional(),
  notes: z.string().trim().max(2000).optional(),
  approved: z.boolean().optional(),
});

export const updateClinicianLeaveSchema = z.object({
  startDate: z.string().trim().max(50).optional(),
  endDate: z.string().trim().max(50).optional(),
  days: z.union([z.number(), z.string()]).optional(),
  leaveType: z.string().trim().max(50).optional(),
  contract: z.string().trim().max(50).optional(),
  contractType: z.string().trim().max(50).optional(),
  notes: z.string().trim().max(2000).optional(),
  approved: z.boolean().optional(),
});

export const addClientHistorySchema = z.object({
  clientId: z.string().trim().max(100).optional(),
  clientName: z.string().trim().max(255).optional(),
  practiceId: z.string().trim().max(100).optional(),
  practiceName: z.string().trim().max(255).optional(),
  role: z.string().trim().max(100).optional(),
  startDate: z.string().trim().max(50).optional(),
  endDate: z.string().trim().max(50).nullable().optional(),
  notes: z.string().trim().max(2000).optional(),
});

export const addProjectMappingSchema = z.object({
  practiceId: z.string().trim().min(1).max(100).optional(),
  surgeryId: z.string().trim().min(1).max(100).optional(),
  role: z.string().trim().max(100).optional(),
  hours: z.union([z.number(), z.string()]).optional(),
  notes: z.string().trim().max(2000).optional(),
});

export const updateClinicianComplianceDocSchema = z.object({
  docType: z.string().trim().max(100).optional(),
  documentName: z.string().trim().max(255).optional(),
  expiryDate: z.string().trim().max(50).nullable().optional(),
  status: z.string().trim().max(50).optional(),
  notes: z.string().trim().max(2000).optional(),
});

/** Days before expiry, the first reminder first. */
const reminderDays = z.array(z.coerce.number().int().min(0).max(365)).max(20).transform((days) => [...new Set(days)].sort((a, b) => b - a));

/* ── Module 06: clinicians' compliance documents ─────────────────────────── */
export const uuidParam = z.string().trim().refine(isUuid, "Not a valid id");

/** A calendar day, kept as "YYYY-MM-DD"; empty means no date. */
const calendarDay = z.string().trim().max(50).nullable().transform((value, ctx) => {
  try {
    return toDateColumn(value, "expiryDate");
  } catch (err: any) {
    ctx.addIssue({ code: "custom", message: err.message });
    return z.NEVER;
  }
});

/** A file already in the object store: its address and its name. */
const storedFile = {
  fileUrl:  z.string().trim().max(2048).optional(),
  fileName: z.string().trim().max(400).optional(),
};

export const clinicianDocumentSchema = z.object({
  docName:    z.string().trim().max(200).optional(),
  docKey:     z.string().trim().max(200).optional(),
  notes:      z.string().max(2000).optional(),
  mandatory:  z.union([z.boolean(), z.enum(["true", "false"])]).optional(),
  expiryDate: calendarDay.optional(),
  ...storedFile,
});

export const addCertificateSchema = z.object({
  name:       z.string().trim().min(1, "name is required").max(200),
  expiryDate: calendarDay.optional(),
  ...storedFile,
});
export const updateCertificateSchema = addCertificateSchema.partial();

/** The version the reviewer looked at: a decision is about that file and that date only. */
const reviewedVersion = z.string({ message: "version is required: open the document before you decide" }).trim().min(1).max(64);

/** The reviewer confirms the expiry date, or corrects it (CMP 02). */
export const approveComplianceDocSchema = z.object({ expiryDate: calendarDay.optional(), version: reviewedVersion });

const fromJson = (value: unknown) => {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return value; }
};

/** The rows of a bulk upload (CMP 03); next to files, a multipart request carries them as JSON text. */
export const bulkComplianceSchema = z.object({
  documents: z.preprocess(fromJson, z.array(z.object({
    clinicianId:     uuidParam,
    catalogueId:     uuidParam,
    certificateName: z.string().trim().max(200).optional(),
    expiryDate:      calendarDay.optional(),
    fileName:        z.string().trim().min(1, "fileName is required").max(255),
    size:            z.number().nonnegative().optional(),
    fileUrl:         z.string().trim().max(1000).optional(),
  })).min(1, "documents[] must not be empty").max(COMPLIANCE_BULK_MAX_FILES)),
});

/** What the browser is about to upload. */
export const blobUploadTokenSchema = z.object({
  contentType: z.string().trim().max(200).optional(),
  size:        z.coerce.number().nonnegative().optional(),
  fileName:    z.string().trim().max(400).optional(),
});

export const fileLinkSchema = z.object({ download: z.boolean().optional() }).default({});

export const complianceListQuerySchema = z.object({
  opsManager:    z.union([z.literal(""), uuidParam]).optional(),
  client:        z.string().trim().max(100).optional(),
  clinicianType: z.string().trim().max(50).optional(),
  document:      z.union([z.literal(""), uuidParam]).optional(),
  search:        z.string().trim().max(255).optional(),
});
export const complianceExportQuerySchema = complianceListQuerySchema.extend({ format: z.enum(["csv", "pdf"]) });

export const rejectComplianceDocSchema = z.object({
  reason: z.string().trim().min(1, "reason is required").max(1000),
  version: reviewedVersion,
});

export const assignComplianceGroupsSchema = z.object({
  groupIds: z.array(z.union([z.string().trim().max(100), z.number()])).max(100),
});

/* ── Module 07: training and supervision ───────────────────────────────────
   Every body here is a strictObject: a field it does not know is refused with a 400. A plain z.object drops such
   a field and lets the request through, so the screen said "saved" while a reflection, a RAG status, action items
   and the CPPE status were thrown away. */

/** A day that exists, kept as "YYYY-MM-DD". */
const isDay = (value: string) => { try { return /^\d{4}-\d{2}-\d{2}$/.test(value) && toDateColumn(value) === value; } catch { return false; } };
const day = z.string().trim().refine(isDay, "Not a valid date (YYYY-MM-DD)");
const month = z.string().trim().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Not a valid month (YYYY-MM)");
const filled = (what: string, max: number) => z.string().trim().min(1, `${what} is required`).max(max);
/** A flag in JSON, or as text next to a file. */
const flag = z.union([z.boolean(), z.enum(["true", "false"]).transform((v) => v === "true")]);
const longText = z.string().max(20_000);
const notEmpty = [(body: object) => Object.keys(body).length > 0, "Nothing to change"] as const;

const sessionType = z.enum(["monthly", "remote", "reflection_incident"]);
const sessionStatus = z.enum(["booked", "attended", "missed", "cancelled"]);
const ragStatus = z.enum(["red", "amber", "green"]);
/** Section 10 pt9: a missed or cancelled session needs a reason. */
const reasonWhenNotHeld = (body: { status?: string; statusReason?: string }, ctx: z.RefinementCtx) => {
  if (["missed", "cancelled"].includes(body.status ?? "") && !body.statusReason)
    ctx.addIssue({ code: "custom", path: ["statusReason"], message: "A missed or cancelled session needs a reason" });
};
/** Other keys of an item or a CPPE module come from older records and are kept. */
const actionItems = z.array(z.looseObject({
  text: filled("text", 1000), dueDate: z.string().trim().max(50).nullable().optional(), done: z.boolean().optional(),
})).max(100);
const cppeModules = z.array(z.looseObject({
  name: z.string().trim().max(255), status: z.string().trim().max(50).optional(), completedAt: z.string().trim().max(50).nullable().optional(),
})).max(200);

export const createSessionSchema = z.strictObject({
  scheduledDate: day,
  type:          sessionType,
  supervisorId:  uuidParam.optional(),
  status:        sessionStatus.optional(),
  statusReason:  z.string().trim().max(1000).optional(),
  notes:         longText.optional(),
  actionItems:   actionItems.optional(),
}).superRefine(reasonWhenNotHeld);
export const updateSessionSchema = z.strictObject({
  scheduledDate: day.optional(),
  type:          sessionType.optional(),
  supervisorId:  uuidParam.optional(),
  notes:         longText.optional(),
  actionItems:   actionItems.optional(),
}).refine(...notEmpty);
export const sessionStatusSchema = z.strictObject({
  status: sessionStatus, statusReason: z.string().trim().max(1000).optional(),
  /** true = a colour that was set by hand goes, and the colour follows the status again. */
  resetRag: z.boolean().optional(),
}).superRefine(reasonWhenNotHeld);
export const sessionRagSchema = z.strictObject({ ragStatus, reason: filled("A reason", 1000) });
export const reflectionSchema = z.strictObject({ text: longText.optional(), submit: flag.default(false) });
export const sessionListQuerySchema = z.object({
  clinician: uuidParam.optional(), supervisor: uuidParam.optional(), type: sessionType.optional(), status: sessionStatus.optional(), rag: ragStatus.optional(),
  reflection: z.enum(["pending", "in_progress", "completed", "overdue"]).optional(),
  from: day.optional(), to: day.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200), offset: z.coerce.number().int().min(0).default(0),
});

export const supervisionFormSchema = z.strictObject({
  answers:       z.record(z.string().trim().min(1).max(200), z.union([longText, z.number(), z.boolean(), z.null()]))
    .refine((answers) => Object.keys(answers).length <= 200, "Too many answers").optional(),
  clinicalCases: longText.optional(),
  complete:      z.literal(true).optional(),
}).refine(...notEmpty);

export const missedLogQuerySchema = z.object({
  period: z.enum(["3m", "6m", "9m", "12m", "ytd"]).optional(), month: month.optional(), clinician: uuidParam.optional(),
}).refine((q) => !(q.period && q.month), { message: "Choose a period or a month, not both", path: ["month"] });
export const rebookingSchema = z.strictObject({ rebookedSessionId: uuidParam.nullable() });

export const createCompetencySchema = z.strictObject({ name: filled("name", 255), group: z.string().trim().max(255).optional(), active: z.boolean().optional() });
export const updateCompetencySchema = z.strictObject({ name: filled("name", 255).optional(), group: z.string().trim().max(255).optional(), active: z.boolean().optional() }).refine(...notEmpty);
export const clinicianCompetencySchema = z.strictObject({
  status: z.enum(["not_yet", "achieved_this_session", "reviewed_previously"]), dateDemonstrated: day.nullable().optional(), sessionId: uuidParam.nullable().optional(),
}).refine((body) => body.status === "not_yet" || body.dateDemonstrated, { message: "The date it was demonstrated is required", path: ["dateDemonstrated"] });
export const selfAssessmentSchema = z.strictObject({
  answers: z.array(z.strictObject({ competencyId: uuidParam, selfAssessment: z.string().trim().max(2000) })).max(500).default([]),
  submit:  z.boolean().default(false),
});

export const updateCppeSchema = z.strictObject({
  enrolled:     z.boolean().optional(),
  exempt:       z.boolean().optional(),
  completed:    z.boolean().optional(),
  exemptReason: z.string().trim().max(1000).nullable().optional(),
  startDate:    day.nullable().optional(),
  /** The days used before Module 08 counts them. null = not known. */
  daysUsedBefore: z.number().min(0).max(366).multipleOf(0.01).nullable().optional(),
  modules:      cppeModules.optional(),
  notes:        longText.optional(),
}).refine(...notEmpty);

/** The limits of TRN 09: the days of CPPE leave and the length of the course. */
export const cppeSettingsSchema = z.strictObject({ maxDays: z.number().int().min(1).max(366).optional(), courseMonths: z.number().int().min(1).max(120).optional() }).refine(...notEmpty);

export const cppeListQuerySchema = z.object({
  status: z.enum(CPPE_STATUSES).optional(), progress: z.enum(CPPE_PROGRESS).optional(), maxMonthsRemaining: z.coerce.number().int().min(0).max(120).optional(),
});

export const createAlertSchema = z.strictObject({ title: filled("title", 500), alertDate: day });
export const updateAlertSchema = z.strictObject({ title: filled("title", 500).optional(), alertDate: day.optional() }).refine(...notEmpty);
export const createResourceSchema = z.strictObject({ title: filled("title", 500), category: filled("category", 255) });
export const updateResourceSchema = createResourceSchema.partial().refine(...notEmpty);
export const resourceListQuerySchema = z.object({ category: z.string().trim().max(255).optional(), search: z.string().trim().max(255).optional() });
/** `version` is for a resource; without it the link is to the current file. */
export const trainingFileLinkSchema = z.strictObject({ download: z.boolean().optional(), version: z.number().int().min(1).optional() }).default({});
/** For a route that takes nothing, or only a file. */
export const emptyBodySchema = z.strictObject({}).default({});

export const updateOnboardingDocSchema = z.object({
  status: z.string().trim().max(50).optional(),
  notes: z.string().trim().max(2000).optional(),
  welcomeEmailSent: z.boolean().optional(),
  welcomePackSent: z.boolean().optional(),
  itAccountCreated: z.boolean().optional(),
  smartcardOrdered: z.boolean().optional(),
});

export const linkClinicianUserSchema = z.object({
  userId: z.union([z.string().trim().max(100), z.number()]).nullable().optional(),
});

export const updateClinicianUserLoginSchema = z.object({
  email: z.string().trim().email("Invalid email address").max(255).toLowerCase(),
});

export const updateSystemAccessSchema = z.object({
  systemName: z.string().trim().max(100).optional(),
  hasAccess: z.boolean().optional(),
  accessLevel: z.string().trim().max(100).optional(),
  notes: z.string().trim().max(2000).optional(),
});

export const restrictClinicianSchema = z.object({
  reason: z.string().trim().min(1, "Reason is required").max(1000),
});


// ─── BATCH B: CLIENTS, COMPLIANCE, INTEGRATIONS ─────────────────────────────

// §10.2: ONE contact shape for contacts, decision makers and finance contacts at
// every client level. name required; email validated if present; role/phone/type free.
export const clientContactSchema = z.object({
  _id:   z.string().trim().max(100).optional(),
  id:    z.string().trim().max(100).optional(),
  name:  z.string().trim().min(1, "Contact name is required").max(255),
  role:  z.string().trim().max(150).optional(),
  email: z.union([z.string().trim().email("Invalid contact email").max(255), z.literal("")]).optional(),
  phone: z.string().trim().max(50).optional(),
  type:  z.string().trim().max(60).optional(),
}).passthrough();

const contactArray = z.array(clientContactSchema);

// §10.2: ICB record status (approved enumerated values).
export const ICB_STATUSES = ["Active", "Inactive"] as const;
const icbStatus = z.enum(ICB_STATUSES, { message: "status must be Active or Inactive" });

export const createICBSchema = z.object({
  name: z.string().trim().min(1, "ICB name is required").max(255),
  region: z.string().trim().max(100).optional(),
  code: z.string().trim().max(50).optional(),
  notes: z.string().trim().max(2000).optional(),
  website: z.string().trim().max(500).optional(),
  status: icbStatus.optional(),
  contacts: contactArray.optional(),
  decisionMakers: contactArray.optional(),
  financeContacts: contactArray.optional(),
});

export const updateICBSchema = z.object({
  name: z.string().trim().max(255).optional(),
  region: z.string().trim().max(100).optional(),
  code: z.string().trim().max(50).optional(),
  notes: z.string().trim().max(2000).optional(),
  website: z.string().trim().max(500).optional(),
  status: icbStatus.optional(),
  contacts: contactArray.optional(),
  decisionMakers: contactArray.optional(),
  financeContacts: contactArray.optional(),
  isActive: z.boolean().optional(),
});

export const createFederationSchema = z.object({
  name: z.string().trim().min(1, "Federation name is required").max(255),
  icb: z.string().trim().max(100).optional(),
  type: z.string().trim().max(50).optional(),
  notes: z.string().trim().max(2000).optional(),
  contacts: contactArray.optional(),
  decisionMakers: contactArray.optional(),
  financeContacts: contactArray.optional(),
});

export const updateFederationSchema = z.object({
  name: z.string().trim().max(255).optional(),
  icb: z.string().trim().max(100).optional(),
  type: z.string().trim().max(50).optional(),
  notes: z.string().trim().max(2000).optional(),
  contacts: contactArray.optional(),
  decisionMakers: contactArray.optional(),
  financeContacts: contactArray.optional(),
  isActive: z.boolean().optional(),
});

export const createPCNSchema = z.object({
  name: z.string().trim().min(1, "PCN name is required").max(255),
  icb: z.string().trim().max(100).optional(),
  federation: z.string().trim().max(100).optional(),
  notes: z.string().trim().max(2000).optional(),
  tags: z.array(z.string()).optional(),
  priority: z.string().trim().max(50).optional(),
  contacts: contactArray.optional(),
  decisionMakers: contactArray.optional(),
  financeContacts: contactArray.optional(),
  clientFacingData: z.record(z.string(), z.any()).optional(),
  annualSpend: z.coerce.number().nonnegative("Annual spend must be a non-negative number").optional(),
});

export const updatePCNSchema = z.object({
  name: z.string().trim().max(255).optional(),
  icb: z.string().trim().max(100).optional(),
  federation: z.string().trim().max(100).optional(),
  notes: z.string().trim().max(2000).optional(),
  tags: z.array(z.string()).optional(),
  priority: z.string().trim().max(50).optional(),
  contacts: contactArray.optional(),
  decisionMakers: contactArray.optional(),
  financeContacts: contactArray.optional(),
  clientFacingData: z.record(z.string(), z.any()).optional(),
  annualSpend: z.coerce.number().nonnegative("Annual spend must be a non-negative number").optional(),
  isActive: z.boolean().optional(),
});

/**
 * §10.2 system-access record shape: { system, accessLevel, status, notes }.
 * `system` is required. Legacy records used `code`; it is accepted and mapped to
 * `accessLevel` (when accessLevel is not set) so existing data is not lost.
 * accessLevel/status are validated free strings — the accessible spec does not
 * enumerate a fixed allowed-value set, so no enum is invented here.
 * passthrough keeps incidental fields the UI relies on (e.g. _id, grantedAt).
 */
export const systemAccessItemSchema = z.object({
  system: z.string().trim().min(1, "system is required").max(100),
  accessLevel: z.string().trim().max(100).optional(),
  code: z.string().trim().max(100).optional(), // legacy → accessLevel
  status: z.string().trim().max(100).optional(),
  notes: z.string().trim().max(2000).optional(),
}).passthrough().transform((item: any) => {
  const out = { ...item };
  if ((out.accessLevel === undefined || out.accessLevel === "") && out.code) {
    out.accessLevel = out.code;
  }
  return out;
});
export const systemAccessArray = z.array(systemAccessItemSchema);

export const createPracticeSchema = z.object({
  name: z.string().trim().min(1, "Practice name is required").max(255),
  systemAccess: systemAccessArray.optional(),
  systemAccessNotes: z.string().trim().max(2000).optional(),
  // pcn required for the norm; a "Direct" surgery supplies `icb` instead (enforced in the controller).
  pcn: z.string().trim().max(100).optional(),
  icb: z.string().trim().max(100).optional(),
  contractType: z.string().trim().max(50).optional(),
  odsCode: z.string().trim().max(50).optional(),
  notes: z.string().trim().max(2000).optional(),
  contacts: contactArray.optional(),
  decisionMakers: contactArray.optional(),
  financeContacts: contactArray.optional(),
  clinicalSystem: z.string().trim().max(100).optional(),
  annualSpend: z.coerce.number().nonnegative("Annual spend must be a non-negative number").optional(),
}).superRefine((data, ctx) => {
  // §10.1: a "Direct" surgery needs an ICB; every other practice needs a PCN. Enforced
  // at the validation layer so the rejection keeps the standard VALIDATION_ERROR shape.
  const isDirect = String(data.contractType || "").trim().toLowerCase() === "direct";
  if (isDirect) {
    if (!data.icb) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["icb"], message: "A Direct surgery must be linked to an ICB" });
  } else if (!data.pcn) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["pcn"], message: "PCN is required" });
  }
});

export const updatePracticeSchema = z.object({
  name: z.string().trim().max(255).optional(),
  systemAccess: systemAccessArray.optional(),
  systemAccessNotes: z.string().trim().max(2000).optional(),
  pcn: z.string().trim().max(100).optional(),
  icb: z.string().trim().max(100).optional(),
  contractType: z.string().trim().max(50).optional(),
  odsCode: z.string().trim().max(50).optional(),
  notes: z.string().trim().max(2000).optional(),
  contacts: contactArray.optional(),
  decisionMakers: contactArray.optional(),
  financeContacts: contactArray.optional(),
  clinicalSystem: z.string().trim().max(100).optional(),
  annualSpend: z.coerce.number().nonnegative("Annual spend must be a non-negative number").optional(),
  isActive: z.boolean().optional(),
});

/**
 * §10.10 approved meeting types. Stored as slugs; the four below are the only
 * values accepted on write. Legacy rows (e.g. "clinician_meeting", "governance")
 * remain readable and are displayed as-is / defaulted sensibly in the UI.
 */
export const MEETING_TYPES = ["monthly_review", "ad_hoc", "onboarding", "other"] as const;

export const addPCNMeetingSchema = z.object({
  month: z.string().trim().min(1, "Month is required").max(50),
  date: z.string().trim().max(50).optional(),
  type: z.enum(MEETING_TYPES, { message: "Invalid meeting type" }).optional().default("other"),
  status: z.string().trim().max(50).optional(),
  title: z.string().trim().max(255).optional(),
  notes: z.string().trim().max(2000).optional(),
  attendees: z.any().optional(),
});

/** Query filter for the §10.10 meetings tracker. */
export const meetingTrackerQuerySchema = z.object({
  status: z.enum(["booked", "not-booked"]).optional(),
});

/**
 * CLI 05 / D5 — contact-history entry types. The signed spec lists six communication
 * types: emails, calls, meetings, contracts, complaints, system access requests →
 * canonical tokens email, call, meeting, contract, complaint, system_access. The system
 * additionally ships note/document/report/other (documented in models/ContactHistory and
 * used by the frontend picker + the internal monthly-report hook). The enum below is the
 * existing documented vocabulary — no invented types — so the six are accepted and a
 * genuinely unknown value is rejected, without regressing the shipped types.
 */
export const CONTACT_HISTORY_TYPES = [
  "email", "call", "meeting", "contract", "complaint", "system_access",
  "note", "document", "report", "other",
] as const;

const contactHistoryType = z
  .preprocess(
    (v) => (typeof v === "string" ? v.trim().toLowerCase() : v),
    z.enum(CONTACT_HISTORY_TYPES, { message: "Invalid contact-history type" })
  )
  .optional();

export const addContactHistorySchema = z.object({
  type: contactHistoryType,
  subject: z.string().trim().min(1, "Subject is required").max(255),
  body: z.string().trim().max(4000).optional(),
  notes: z.string().trim().max(4000).optional(),
  date: z.string().trim().max(50).optional(),
});

export const updateContactHistorySchema = z.object({
  type: contactHistoryType,
  subject: z.string().trim().max(255).optional(),
  body: z.string().trim().max(4000).optional(),
  notes: z.string().trim().max(4000).optional(),
  date: z.string().trim().max(50).optional(),
});

export const decisionMakersSchema = z.object({
  decisionMakers: z.array(clientContactSchema),
});

export const financeContactsSchema = z.object({
  financeContacts: z.array(clientContactSchema),
});

export const toggleRestrictedSchema = z.object({
  isRestricted: z.boolean().optional(),
  restricted: z.boolean().optional(),
  reason: z.string().trim().max(1000).optional(),
});

export const massEmailSchema = z.object({
  subject: z.string().trim().min(1, "Subject is required").max(255),
  body: z.string().trim().max(10000).optional(),
  message: z.string().trim().max(10000).optional(),
  // Recipients are { name?, email } objects — the shape the compose modal actually
  // sends. (Previously z.array(z.string()), which never matched the controller's
  // r.email access, so the validated route always 400'd.)
  recipients: z.array(z.object({
    name:  z.string().trim().max(255).optional(),
    email: z.string().trim().email("Invalid recipient email").max(255),
  })).optional(),
}).refine(d => (d.body && d.body.trim().length > 0) || (d.message && d.message.trim().length > 0), {
  message: "Body or message is required",
  path: ["body"],
});

// ─── EMAIL TEMPLATES (Module 02 / CLI 08) ───────────────────────────────────
// Scope is EXACTLY these three client levels per spec — no ICB/Federation/others.
export const EMAIL_TEMPLATE_SCOPES = ["PCN", "Practice", "Surgery"] as const;

const emailTemplateScope = z.enum(EMAIL_TEMPLATE_SCOPES, {
  message: "Scope must be one of: PCN, Practice, Surgery",
});

// Reject any placeholder outside the four supported merge fields.
const flagUnknownPlaceholders = (
  data: { subject?: string; body?: string },
  ctx: z.RefinementCtx
) => {
  const unknown = findUnknownPlaceholders(data.subject || "", data.body || "");
  if (unknown.length) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["body"],
      message:
        `Unknown placeholder(s): ${unknown.map((u) => `{{${u}}}`).join(", ")}. ` +
        `Allowed: {{clientName}}, {{pcnName}}, {{contactName}}, {{date}}`,
    });
  }
};

export const createEmailTemplateSchema = z
  .object({
    name:    z.string().trim().min(1, "Name is required").max(150),
    scope:   emailTemplateScope,
    subject: z.string().trim().min(1, "Subject is required").max(255),
    body:    z.string().trim().min(1, "Body is required").max(20000),
  })
  .superRefine(flagUnknownPlaceholders);

export const updateEmailTemplateSchema = z
  .object({
    name:    z.string().trim().min(1, "Name is required").max(150).optional(),
    scope:   emailTemplateScope.optional(),
    subject: z.string().trim().min(1, "Subject is required").max(255).optional(),
    body:    z.string().trim().min(1, "Body is required").max(20000).optional(),
  })
  .superRefine(flagUnknownPlaceholders);

export const emailTemplateListQuerySchema = z.object({
  scope: emailTemplateScope.optional(),
});

export const renderEmailTemplateSchema = z
  .object({
    clientName:  z.string().trim().max(255).optional(),
    pcnName:     z.string().trim().max(255).optional(),
    contactName: z.string().trim().max(255).optional(),
    date:        z.string().trim().max(100).optional(),
  })
  .passthrough();

export const systemAccessRequestSchema = z.object({
  clinicianId: z.string().trim().min(1, "clinicianId is required").max(100),
  systemName: z.string().trim().max(100).optional(),
  accessLevel: z.string().trim().max(100).optional(),
  notes: z.string().trim().max(2000).optional(),
});

const flagQuery = z.enum(["true", "false"]).optional();
const wordQuery = z.string().trim().max(255).optional();
export const catalogueQuerySchema = z.object({
  active: flagQuery, mandatory: flagQuery, expirable: flagQuery, autoSendOnBooking: flagQuery, preStartRequired: flagQuery,
  category: wordQuery, applicableTo: wordQuery, search: wordQuery,
});
export const documentGroupQuerySchema = z.object({
  active: flagQuery, autoAssignOnBooking: flagQuery, isPreStartChecklist: flagQuery,
  applicableEntityTypes: wordQuery, applicableContractTypes: wordQuery,
});

/** One word or a list of them. */
const wordOrWords = z.union([z.string().trim().max(50), z.array(z.string().trim().max(50)).max(20)]);

export const createComplianceDocSchema = z.object({
  name: z.string().trim().min(1, "Document name is required").max(255),
  description: z.string().trim().max(2000).optional(),
  category: z.string().trim().max(100).optional(),
  requiredFor: z.array(z.string().trim().max(50)).max(10).optional(),
  applicableTo: wordOrWords.nullable().optional(),
  displayOrder: z.union([z.number(), z.string()]).optional(),
  mandatory: z.boolean().optional(),
  expirable: z.boolean().nullable().optional(),
  active: z.boolean().optional(),
  defaultExpiryDays: z.union([z.number(), z.string()]).nullable().optional(),
  reminderDays: reminderDays.optional(),
  autoSendOnBooking: z.boolean().optional(),
  preStartRequired: z.boolean().optional(),
  templateFileUrl: z.string().trim().max(500).optional(),
  templateFileName: z.string().trim().max(255).optional(),
  clinicianCanUpload: z.boolean().optional(),
  visibleToClinician: z.boolean().optional(),
  defaultReminderDays: z.union([z.number(), z.string()]).nullable().optional(),
  notes: z.string().trim().max(2000).optional(),
});

export const updateComplianceDocSchema = z.object({
  name: z.string().trim().max(255).optional(),
  description: z.string().trim().max(2000).optional(),
  category: z.string().trim().max(100).optional(),
  requiredFor: z.array(z.string().trim().max(50)).max(10).optional(),
  applicableTo: wordOrWords.nullable().optional(),
  displayOrder: z.union([z.number(), z.string()]).optional(),
  mandatory: z.boolean().optional(),
  expirable: z.boolean().nullable().optional(),
  active: z.boolean().optional(),
  defaultExpiryDays: z.union([z.number(), z.string()]).nullable().optional(),
  reminderDays: reminderDays.optional(),
  autoSendOnBooking: z.boolean().optional(),
  preStartRequired: z.boolean().optional(),
  templateFileUrl: z.string().trim().max(500).optional(),
  templateFileName: z.string().trim().max(255).optional(),
  clinicianCanUpload: z.boolean().optional(),
  visibleToClinician: z.boolean().optional(),
  defaultReminderDays: z.union([z.number(), z.string()]).nullable().optional(),
  notes: z.string().trim().max(2000).optional(),
});

export const createDocumentGroupSchema = z.object({
  name: z.string().trim().min(1, "Group name is required").max(255),
  description: z.string().trim().max(2000).optional(),
  displayOrder: z.union([z.number(), z.string()]).optional(),
  active: z.boolean().optional(),
  applicableEntityTypes: z.array(z.string().trim().max(50)).max(20).optional(),
  documents: z.array(z.string().trim().max(100)).max(500).optional(),
  isPreStartChecklist: z.boolean().optional(),
  autoAssignOnBooking: z.boolean().optional(),
  applicableContractTypes: z.array(z.string()).optional(),
  colour: z.string().trim().max(50).optional(),
  notes: z.string().trim().max(2000).optional(),
});

export const updateDocumentGroupSchema = z.object({
  name: z.string().trim().max(255).optional(),
  description: z.string().trim().max(2000).optional(),
  displayOrder: z.union([z.number(), z.string()]).optional(),
  active: z.boolean().optional(),
  applicableEntityTypes: z.array(z.string().trim().max(50)).max(20).optional(),
  documents: z.array(z.string().trim().max(100)).max(500).optional(),
  isPreStartChecklist: z.boolean().optional(),
  autoAssignOnBooking: z.boolean().optional(),
  applicableContractTypes: z.array(z.string()).optional(),
  colour: z.string().trim().max(50).optional(),
  notes: z.string().trim().max(2000).optional(),
});

export const xeroSyncContactSchema = z.object({
  entityId: z.string().trim().min(1, "entityId is required").max(100),
  entityType: z.enum(["client", "clinician"]),
});

export const updateClientFacingDataSchema = z.object({
  showMonthlyMeetings: z.boolean().optional(),
  showClinicianMeetings: z.boolean().optional(),
  publicNotes: z.string().trim().max(2000).optional(),
}).passthrough();

export const updateEntityRestrictedCliniciansSchema = z.object({
  clinicianIds: z.array(z.string().trim().max(100)),
  reason: z.string().trim().max(500).optional(), // required by the controller when a clinician is added
});

export const reportingArchiveSchema = z.object({
  fileUrl: z.string().trim().max(500).optional(),
  fileName: z.string().trim().max(255).optional(),
  mimeType: z.string().trim().max(100).optional(),
  fileSize: z.union([z.number(), z.string()]).optional(),
  month: z.union([z.number(), z.string()]).optional(),
  year: z.union([z.number(), z.string()]).optional(),
  notes: z.string().trim().max(2000).optional(),
}).superRefine((data, ctx) => {
  // §10.7 — enforce allowed type + max 25MB on the monthly report file.
  for (const e of validateDocumentFile(data, { requireFileName: false })) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: [e.field], message: e.message });
  }
});

export const addEntityDocumentUploadsSchema = z.object({
  uploads: z.array(z.record(z.string(), z.any())).optional(),
  expiryDate: z.string().trim().max(50).nullable().optional(),
  notes: z.string().trim().max(2000).optional(),
  reference: z.string().trim().max(255).optional(),
}).superRefine((data, ctx) => {
  // §10.7 — enforce allowed type + max 25MB on every uploaded document.
  (data.uploads || []).forEach((u: any, i: number) => {
    for (const e of validateDocumentFile(u, { requireFileName: true })) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["uploads", i, e.field], message: e.message });
    }
  });
});

export const upsertEntityDocumentSchema = z.object({
  status: z.string().trim().max(50).optional(),
  expiryDate: z.string().trim().max(50).nullable().optional(),
  notes: z.string().trim().max(2000).optional(),
  reference: z.string().trim().max(255).optional(),
}).passthrough();

export const updateEntityDocumentUploadSchema = z.object({
  notes: z.string().trim().max(2000).optional(),
  expiryDate: z.string().trim().max(50).nullable().optional(),
  status: z.string().trim().max(50).optional(),
}).passthrough();

export const searchClientsQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
});

export const upsertComplianceDocSchema = z.object({
  fileName: z.string().trim().max(255).optional(),
  mimeType: z.string().trim().max(100).optional(),
  fileSize: z.union([z.number(), z.string()]).optional(),
  expiryDate: z.string().trim().max(100).optional(),
  renewalDate: z.string().trim().max(100).optional(),
  notes: z.string().trim().max(2000).optional(),
  status: z.string().trim().max(50).optional(),
}).passthrough().optional();

export const removeRestrictedClientSchema = z.object({
  removeReason: z.string().trim().max(1000).optional(),
  reason: z.string().trim().max(1000).optional(),
}).passthrough().optional();

export const checkRestrictedQuerySchema = z.object({
  clinicianId: z.string().trim().min(1).max(100),
  practiceId: z.string().trim().min(1).max(100),
});

export const checkComplianceQuerySchema = z.object({
  clinicianId: z.string().trim().min(1).max(100),
});

export const duplicateDocumentGroupSchema = z.object({
  name: z.string().trim().min(1, "New group name is required").max(255),
});



/* ── AUTH 07: Configurable Roles & Permissions Schemas ──────────────── */
export const permissionRuleSchema = z.object({
  action: z.enum(["manage", "create", "read", "update", "delete", "approve"]),
  subject: z.string().trim().min(1).max(50),
  inverted: z.boolean().optional().default(false),
  conditions: z.record(z.string(), z.any()).optional().default({}),
});

export const updateRolePermissionsSchema = z.object({
  permissions: z.array(permissionRuleSchema).min(1, "At least one permission rule is required"),
});

export const createRoleSchema = z.object({
  key: z
    .string()
    .trim()
    .min(2)
    .max(50)
    .regex(/^[a-z0-9_-]+$/, "Role key must be lowercase alphanumeric with underscores/hyphens"),
  name: z.string().trim().min(2).max(100),
  description: z.string().trim().max(500).optional(),
  permissions: z.array(permissionRuleSchema).optional(),
});

export const roleKeyParamSchema = z.object({
  roleKey: z.string().trim().min(2).max(50),
});
