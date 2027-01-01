/**
 * lib/validation.ts
 *
 * Zod schema definitions and validation middleware for Module 01 routes.
 * Enforces strict input validation and sanitization prior to any database operation.
 */

import { z } from "zod";
import { BOOKING_STATUSES, COVER_REQUEST_STATUSES, EXPERIENCE_OPTIONS, GAP_REASONS, SERVICE_CODES, SHIFT_STATUSES, isShiftStatus, normaliseShiftStatus } from "../config/rotaConfig.js";
import { daysBetween } from "./dateOnly.js";
import { Request, Response, NextFunction } from "express";
import { findUnknownPlaceholders } from "./mergeFields.js";
import { validateDocumentFile } from "./documentPolicy.js";
import {
  CONTRACT_CLIENT_TYPES,
  CONTRACT_TYPES,
  CONTRACT_STATUSES,
  CONTRACT_DOC_TYPES,
  CONTRACT_DOC_STATUSES,
  CONTRACT_DOCUSIGN_STATUSES,
  CONTRACT_ADJUSTMENT_TYPES,
  CONTRACT_REQUIRED_SKILLS,
  CONTRACT_NEW_BUSINESS_TYPES,
  CONTRACT_RENEWAL_PRESENTATION_STATUSES,
} from "../config/contractConfig.js";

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

// ── Module 05 rota API (AUTH 14) ─────────────────────────────────────────────

const isoDate = z.string().trim().refine(
  (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v,
  "must be a date, YYYY-MM-DD"
);
const clockTime = z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, "must be a time, HH:MM");
/** A UUID is stored in lower case; the same one in capitals would pass by a restriction. */
const recordId = z.string().trim().min(1).max(100).transform((v) => (z.guid().safeParse(v).success ? v.toLowerCase() : v));
const month = z.coerce.number().int().min(1).max(12);
const year = z.coerce.number().int().min(2000).max(2100);
const emptyToNull = (v: unknown) => (v === "" ? null : v);
/** Optional: "" and null both mean "none". */
const orNone = <T extends z.ZodTypeAny>(schema: T) => z.preprocess(emptyToNull, schema.nullable().optional());
const amount = orNone(z.coerce.number().min(0).max(100000));
const shiftStatus = z.string().trim().transform((v) => normaliseShiftStatus(v))
  .refine(isShiftStatus, { message: `status must be one of: ${SHIFT_STATUSES.join(", ")}` });
const serviceCode = orNone(z.string().trim().toUpperCase().pipe(z.enum(SERVICE_CODES)));
const projectCode = orNone(z.string().trim().max(10)); // the size of the column
const bookingStatus = z.enum(BOOKING_STATUSES).optional();
const flag = z.union([z.boolean(), z.enum(["true", "false"]).transform((v) => v === "true")]);

export const rotaMonthQuerySchema = z.object({ month, year });

export const myRotaQuerySchema = z.object({
  month: month.optional(), year: year.optional(), scope: z.enum(["all", "month"]).optional(), all: z.string().max(5).optional(),
});

const searchText = z.string().trim().max(100).optional();

export const rotaGapsQuerySchema = z.object({
  window: z.enum(["14d", "28d", "2m", "3m", "6m"]).optional(),
  days: z.coerce.number().int().min(1).max(186).optional(),
  ops_manager: recordId.optional(),
  reason: z.enum(GAP_REASONS).optional(),
});

export const coverRequestsQuerySchema = z.object({ status: z.enum([...COVER_REQUEST_STATUSES, "all"]).optional() });

export const coverDashboardQuerySchema = z.object({
  window: z.enum(["1m", "6w", "2m", "3m"]).optional(), month: month.optional(), year: year.optional(), ops_manager: recordId.optional(),
}).refine((q) => !q.month === !q.year, { message: "month and year go together", path: ["month"] });

export const gapIdParamSchema = z.object({ id: z.guid() });

export const gapCliniciansQuerySchema = z.object({
  available_only: flag.optional(), system: searchText, type: searchText, cppe: z.enum(["enrolled", "completed", "exempt"]).optional(),
  workstream: searchText, competency: searchText,
});

export const experienceOptionsSchema = z.object({
  experience_options: z.array(z.enum(EXPERIENCE_OPTIONS)).max(50).transform((list) => [...new Set(list)]),
});

export const rotaSettingsSchema = z.object({ send_day: z.number().int().min(1).max(28).nullable() });

const MAX_EXTERNAL_DAYS = 186;

export const externalRotaQuerySchema = z.object({
  from: isoDate, to: isoDate, client_id: recordId.optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1), page_size: z.coerce.number().int().min(1).max(500).default(200),
})
  .refine((q) => q.to >= q.from, { message: "to must be on or after from", path: ["to"] })
  .refine((q) => daysBetween(q.from, q.to) < MAX_EXTERNAL_DAYS, { message: `at most ${MAX_EXTERNAL_DAYS} days at a time`, path: ["to"] });

export const confirmedShiftsQuerySchema = z.object({ month, year, clinician_id: recordId.optional() });

export const rotaRecordsQuerySchema = z.object({ month: month.optional(), year: year.optional(), client_id: recordId.optional() });

export const dailyBreakdownQuerySchema = z.object({ date: isoDate.optional() });

export const createCoverRequestSchema = z.object({
  shift_id: recordId.optional(),
  date: isoDate.optional(),
  start_time: orNone(clockTime),
  end_time: orNone(clockTime),
  surgery_id: recordId.optional(),
  practice_id: recordId.optional(),
  reason: z.string().trim().max(500).optional(),
  status: z.literal("open").optional(),
});

export const assignCoverRequestSchema = z.object({
  clinician_id: recordId.optional(),
  assigned_to: recordId.optional(),
  service_code: serviceCode,
  booking_status: bookingStatus,
}).refine(d => d.clinician_id || d.assigned_to, {
  message: "clinician_id or assigned_to is required",
});

/** Book cover for a gap. The screens send the camelCase names; the handler gets the one set below. */
export const bookCoverSchema = z.object({
  gapId: z.guid().optional(), gap_id: z.guid().optional(), original_gap_id: z.guid().optional(),
  clinicianId: recordId.optional(), clinician_id: recordId.optional(),
  startTime: orNone(clockTime), start_time: orNone(clockTime),
  endTime: orNone(clockTime), end_time: orNone(clockTime),
  serviceCode, service_code: serviceCode,
  projectCode, project_code: projectCode,
  bookingStatus, booking_status: bookingStatus,
  coverReason: orNone(z.string().trim().max(500)), cover_reason: orNone(z.string().trim().max(500)),
  workstreamsNotes: orNone(z.string().trim().max(2000)), workstreams_notes: orNone(z.string().trim().max(2000)),
  accessRequestNeeded: flag.optional(), access_request_needed: flag.optional(),
}).transform((b) => ({
  gap_id: b.gapId ?? b.gap_id ?? b.original_gap_id,
  clinician_id: b.clinicianId ?? b.clinician_id,
  start_time: b.startTime ?? b.start_time,
  end_time: b.endTime ?? b.end_time,
  service_code: b.serviceCode ?? b.service_code,
  project_code: b.projectCode ?? b.project_code,
  booking_status: b.bookingStatus ?? b.booking_status,
  cover_reason: b.coverReason ?? b.cover_reason,
  workstreams_notes: b.workstreamsNotes ?? b.workstreams_notes,
  access_request_needed: b.accessRequestNeeded ?? b.access_request_needed ?? false,
})).refine((b) => b.gap_id, { message: "gapId is required", path: ["gapId"] })
  .refine((b) => b.clinician_id, { message: "clinicianId is required", path: ["clinicianId"] });

/** Only booking the cover fills a request. */
export const updateCoverStatusSchema = z.object({ status: z.enum(["open", "cancelled"]) });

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

export const generateRotaSchema = z.object({ month, year });

/** The client is not an input: it follows from the practice. */
export const createShiftSchema = z.object({
  practice_id: recordId,
  date: isoDate,
  clinician_id: orNone(recordId),
  day_of_week: z.union([z.number(), z.string().max(20)]).nullable().optional(),
  start_time: orNone(clockTime),
  end_time: orNone(clockTime),
  hours: orNone(z.coerce.number().min(0).max(24)),
  hourly_rate: amount,
  clinical_system: orNone(z.string().trim().max(100)),
  status: shiftStatus.optional(),
  is_cover: flag.optional(),
  booking_status: bookingStatus,
  project_code: projectCode,
  service_code: serviceCode,
  cover_reason: orNone(z.string().trim().max(500)),
  workstreams_notes: orNone(z.string().trim().max(2000)),
});

export const updateShiftSchema = z.object({
  clinician_id: orNone(recordId),
  practice_id: recordId.optional(),
  surgery_id: recordId.optional(),
  date: isoDate.optional(),
  status: shiftStatus.optional(),
  shift_type: shiftStatus.optional(),
  start_time: clockTime.optional(),
  end_time: clockTime.optional(),
  hourly_rate: amount,
  booking_status: bookingStatus,
  clinical_system: orNone(z.string().trim().max(100)),
  project_code: projectCode,
  service_code: serviceCode,
  workstreams_notes: orNone(z.string().trim().max(2000)),
});

const MAX_BULK_DAYS = 366;

export const bulkRotaSchema = z.object({
  practice_id: recordId,
  practice_name: orNone(z.string().trim().max(255)),
  pcn_id: orNone(recordId),
  clinician_id: orNone(recordId),
  clinician_name: orNone(z.string().trim().max(255)),
  date_from: isoDate,
  date_to: isoDate,
  days_of_week: z.array(z.coerce.number().int().min(0).max(6)).min(1).default([1, 2, 3, 4, 5]),
  shift_start: clockTime.default("09:00"),
  shift_end: clockTime.default("17:00"),
  hourly_rate: amount,
  status: shiftStatus.default("working"),
  booking_status: bookingStatus,
  project_code: projectCode,
  clinical_system: orNone(z.string().trim().max(100)),
  service_code: serviceCode,
  notes: orNone(z.string().trim().max(2000)),
}).refine((b) => b.date_to >= b.date_from, { message: "date_to must be on or after date_from", path: ["date_to"] })
  .refine((b) => daysBetween(b.date_from, b.date_to) < MAX_BULK_DAYS, { message: `at most ${MAX_BULK_DAYS} days at a time`, path: ["date_to"] })
  .refine((b) => b.shift_end > b.shift_start, { message: "shift_end must be after shift_start", path: ["shift_end"] })
  .refine((b) => b.status === "gap" || b.clinician_id, { message: "clinician_id is required unless status is gap", path: ["clinician_id"] });

export const confirmRotaSchema = z.object({ client_id: recordId, month, year, by: z.enum(["ops", "workforce"]).optional() });

export const confirmShiftsSchema = z.object({ client_id: recordId, month, year });

export const sendRotaSchema = z.object({ month, year });

export const sendRotaToClientSchema = sendRotaSchema.extend({
  /** The client has the month already and is sent it again. */
  resend: flag.optional(),
  /** All the contacts of the client when left out. */
  recipients: z.array(z.string().trim().toLowerCase().pipe(z.email())).min(1, "choose at least one contact").max(50).optional(),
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

export const bulkComplianceSchema = z.object({
  documents: z.array(z.object({
    clinicianId: z.string().trim().min(1, "clinicianId is required").max(100),
    docName:     z.string().trim().min(1, "docName is required").max(255),
    docKey:      z.string().trim().max(100).optional(),
    fileUrl:     z.string().trim().max(1000).optional(),
    fileName:    z.string().trim().max(255).optional(),
    expiryDate:  z.string().trim().max(50).nullable().optional(),
    mandatory:   z.boolean().optional(),
  })).min(1, "documents[] must not be empty"),
});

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

export const addSupervisionLogSchema = z.object({
  supervisorId: z.string().trim().max(100).optional(),
  supervisor: z.string().trim().max(255).optional(),
  sessionDate: z.string().trim().max(50).optional(),
  notes: z.string().trim().max(2000).optional(),
  competencies: z.any().optional(),
  status: z.string().trim().max(50).optional(),
});

export const updateClinicianComplianceDocSchema = z.object({
  docType: z.string().trim().max(100).optional(),
  documentName: z.string().trim().max(255).optional(),
  expiryDate: z.string().trim().max(50).nullable().optional(),
  status: z.string().trim().max(50).optional(),
  notes: z.string().trim().max(2000).optional(),
});

export const rejectComplianceDocSchema = z.object({
  reason: z.string().trim().min(1, "reason is required").max(1000),
});

export const assignComplianceGroupsSchema = z.object({
  groupIds: z.array(z.union([z.string(), z.number()])),
});

export const updateCPPEDocSchema = z.object({
  cppePathway: z.string().trim().max(100).optional(),
  status: z.string().trim().max(50).optional(),
  mentorAssigned: z.string().trim().max(255).optional(),
  mentorEmail: z.string().trim().email().max(255).optional(),
  notes: z.string().trim().max(2000).optional(),
});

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

/** Module 05 §10 pt5 — PCN, GP or EA: the service code of cover at this practice. "" clears it. */
const practiceType = orNone(z.enum(SERVICE_CODES));

export const createPracticeSchema = z.object({
  practiceType,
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
  practiceType,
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

export const createComplianceDocSchema = z.object({
  name: z.string().trim().min(1, "Document name is required").max(255),
  description: z.string().trim().max(2000).optional(),
  category: z.string().trim().max(100).optional(),
  applicableTo: z.any().optional(),
  displayOrder: z.union([z.number(), z.string()]).optional(),
  mandatory: z.boolean().optional(),
  expirable: z.boolean().optional(),
  active: z.boolean().optional(),
  defaultExpiryDays: z.union([z.number(), z.string()]).optional(),
  reminderDays: z.any().optional(),
  autoSendOnBooking: z.boolean().optional(),
  preStartRequired: z.boolean().optional(),
  templateFileUrl: z.string().trim().max(500).optional(),
  templateFileName: z.string().trim().max(255).optional(),
  clinicianCanUpload: z.boolean().optional(),
  visibleToClinician: z.boolean().optional(),
  defaultReminderDays: z.union([z.number(), z.string()]).optional(),
  notes: z.string().trim().max(2000).optional(),
});

export const updateComplianceDocSchema = z.object({
  name: z.string().trim().max(255).optional(),
  description: z.string().trim().max(2000).optional(),
  category: z.string().trim().max(100).optional(),
  applicableTo: z.any().optional(),
  displayOrder: z.union([z.number(), z.string()]).optional(),
  mandatory: z.boolean().optional(),
  expirable: z.boolean().optional(),
  active: z.boolean().optional(),
  defaultExpiryDays: z.union([z.number(), z.string()]).optional(),
  reminderDays: z.any().optional(),
  autoSendOnBooking: z.boolean().optional(),
  preStartRequired: z.boolean().optional(),
  templateFileUrl: z.string().trim().max(500).optional(),
  templateFileName: z.string().trim().max(255).optional(),
  clinicianCanUpload: z.boolean().optional(),
  visibleToClinician: z.boolean().optional(),
  defaultReminderDays: z.union([z.number(), z.string()]).optional(),
  notes: z.string().trim().max(2000).optional(),
});

export const createDocumentGroupSchema = z.object({
  name: z.string().trim().min(1, "Group name is required").max(255),
  description: z.string().trim().max(2000).optional(),
  displayOrder: z.union([z.number(), z.string()]).optional(),
  active: z.boolean().optional(),
  applicableEntityTypes: z.any().optional(),
  documents: z.array(z.any()).optional(),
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
  applicableEntityTypes: z.any().optional(),
  documents: z.array(z.any()).optional(),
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
  clinicianId: recordId,
  practiceId: recordId,
});

export const checkComplianceQuerySchema = z.object({
  clinicianId: recordId,
});

export const duplicateDocumentGroupSchema = z.object({
  newName: z.string().trim().max(255).optional(),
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


/* ── MODULE 04: CONTRACT MANAGEMENT (CON 01–11) ─────────────────────
 * Zod schemas for the contract API (Step 2). Every input is validated before
 * any DB call (AUTH 14). Enum values come from config/contractConfig.ts, each a
 * flagged working default pending Sir/CPS sign-off. Monetary amounts are entered
 * in POUNDS here and converted to integer pence (lib/money) in the controller
 * (A-money) — the stored fields carry the explicit `…Pence` suffix.
 */

/** CON 07 (§10 pt8) — one required-skill entry: skill from the controlled Module 03 skills list,
 *  a MINIMUM number of years' experience, and an optional clinician type. No competency "level". */
export const contractRequiredSkillSchema = z.object({
  skill: z.enum(CONTRACT_REQUIRED_SKILLS, { message: "skill must be one of the controlled Module 03 skills" }),
  minExperienceYears: z.coerce.number().nonnegative("minExperienceYears must be ≥ 0").max(70).optional().default(0),
  clinicianType: z.string().trim().max(100).optional(),
});

export const createContractSchema = z.object({
  title: z.string().trim().min(1, "Contract title is required").max(255),
  reference: z.string().trim().max(255).optional(),
  clientType: z.enum(CONTRACT_CLIENT_TYPES, { message: "clientType must be PCN or Practice" }),
  client: z.string().trim().min(1, "client is required").max(100),
  contractType: z.enum(CONTRACT_TYPES, { message: "contractType must be ARRS, EA or Direct" }),
  service: z.string().trim().max(255).optional(),
  status: z.enum(CONTRACT_STATUSES).optional(),
  startDate: z.string().trim().max(50).nullable().optional(),
  endDate: z.string().trim().max(50).nullable().optional(),
  renewalDate: z.string().trim().max(50).nullable().optional(),
  renewalDiscussionDate: z.string().trim().max(50).nullable().optional(),
  renewalTermMonths: z.coerce.number().int().nonnegative().max(600).optional(),
  autoRenew: z.boolean().optional(),
  renewalPresentationStatus: z.enum(CONTRACT_RENEWAL_PRESENTATION_STATUSES).optional(),
  docusignStatus: z.enum(CONTRACT_DOCUSIGN_STATUSES).optional(),
  currency: z.string().trim().max(10).optional(),
  // money in POUNDS → converted to integer pence on write (lib/money)
  contractValue: z.coerce.number().nonnegative().optional(),
  annualValue: z.coerce.number().nonnegative().optional(),
  hourlyRate: z.coerce.number().nonnegative().optional(),
  spendToDate: z.coerce.number().nonnegative().optional(),
  // requiredSkills / assignedClinicians are NOT contract-JSON fields (§10 Q1) — they live in the
  // real link tables and are set via /required-skills and /assigned-clinicians.
  minClinicians: z.coerce.number().int().nonnegative().max(1000).optional(),
  // §10 pt14 ownership / new-business
  responsibleOpsManager: z.string().trim().max(100).nullable().optional(),
  newBusinessOrRenewal: z.enum(CONTRACT_NEW_BUSINESS_TYPES).optional(),
  reasonWon: z.string().trim().max(2000).optional(),
  notes: z.string().trim().max(2000).optional(),
});

export const updateContractSchema = z.object({
  title: z.string().trim().min(1).max(255).optional(),
  reference: z.string().trim().max(255).optional(),
  clientType: z.enum(CONTRACT_CLIENT_TYPES, { message: "clientType must be PCN or Practice" }).optional(),
  client: z.string().trim().min(1).max(100).optional(),
  contractType: z.enum(CONTRACT_TYPES, { message: "contractType must be ARRS, EA or Direct" }).optional(),
  service: z.string().trim().max(255).optional(),
  status: z.enum(CONTRACT_STATUSES).optional(),
  startDate: z.string().trim().max(50).nullable().optional(),
  endDate: z.string().trim().max(50).nullable().optional(),
  renewalDate: z.string().trim().max(50).nullable().optional(),
  renewalDiscussionDate: z.string().trim().max(50).nullable().optional(),
  renewalTermMonths: z.coerce.number().int().nonnegative().max(600).optional(),
  autoRenew: z.boolean().optional(),
  renewalPresentationStatus: z.enum(CONTRACT_RENEWAL_PRESENTATION_STATUSES).optional(),
  docusignStatus: z.enum(CONTRACT_DOCUSIGN_STATUSES).optional(),
  signedDate: z.string().trim().max(50).nullable().optional(),
  currency: z.string().trim().max(10).optional(),
  contractValue: z.coerce.number().nonnegative().optional(),
  annualValue: z.coerce.number().nonnegative().optional(),
  hourlyRate: z.coerce.number().nonnegative().optional(),
  spendToDate: z.coerce.number().nonnegative().optional(),
  // requiredSkills / assignedClinicians are NOT contract-JSON fields (§10 Q1) — see createContractSchema.
  minClinicians: z.coerce.number().int().nonnegative().max(1000).optional(),
  // §10 pt14 ownership / new-business
  responsibleOpsManager: z.string().trim().max(100).nullable().optional(),
  newBusinessOrRenewal: z.enum(CONTRACT_NEW_BUSINESS_TYPES).optional(),
  reasonWon: z.string().trim().max(2000).optional(),
  notes: z.string().trim().max(2000).optional(),
  isActive: z.boolean().optional(),
});

/** CON 02/03 — a single repository document (inline on the contract). */
export const contractDocumentSchema = z.object({
  docName: z.string().trim().min(1, "docName is required").max(255),
  docType: z.enum(CONTRACT_DOC_TYPES).optional(),
  status: z.enum(CONTRACT_DOC_STATUSES).optional(),
  fileUrl: z.string().trim().max(1000).optional(),
  fileName: z.string().trim().max(255).optional(),
  mimeType: z.string().trim().max(100).optional(),
  fileSize: z.union([z.number(), z.string()]).optional(),
  expiryDate: z.string().trim().max(50).nullable().optional(),
  signingStatus: z.enum(CONTRACT_DOCUSIGN_STATUSES).optional(),
  notes: z.string().trim().max(2000).optional(),
}).superRefine((data, ctx) => {
  // CON 02 / §10.7 — enforce allowed type + max size only when a file is attached.
  if (data.fileName) {
    for (const e of validateDocumentFile(data, { requireFileName: false })) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [e.field], message: e.message });
    }
  }
});

/** CON 02 — record that a user opened a contract document (reuses the M02 access-log shape). */
export const contractDocumentAccessSchema = z.object({
  documentName: z.string().trim().max(255).optional(),
});

/** CON 06 (§10 pt7) — mid-contract adjustment: a change in HOURS PER WEEK or in VALUE (pounds).
 *  Provide at least one of hoursPerWeekChange / valueChange. `createdBy` is set server-side. */
export const addContractAdjustmentSchema = z.object({
  type: z.enum(CONTRACT_ADJUSTMENT_TYPES, { message: "type must be increase or decrease" }),
  hoursPerWeekChange: z.coerce.number().optional(), // signed change in hours per week
  valueChange: z.coerce.number().optional(),        // POUNDS — signed change in contract value
  adjustedSpend: z.coerce.number().optional(),      // POUNDS — resulting spend delta
  startDate: z.string().trim().max(50).nullable().optional(),
  endDate: z.string().trim().max(50).nullable().optional(),
  reason: z.string().trim().max(2000).optional(),
  approvedBy: z.string().trim().max(100).nullable().optional(),
}).refine(
  (d) => d.hoursPerWeekChange !== undefined || d.valueChange !== undefined,
  { message: "Provide a change in hours per week or in value" }
);

/** CON 07 — set the contract's required skills (controlled list) + headcount. */
export const setContractRequiredSkillsSchema = z.object({
  requiredSkills: z.array(contractRequiredSkillSchema),
  minClinicians: z.coerce.number().int().nonnegative().max(1000).optional(),
});

/** CON 01/05/09 — list filters. */
export const contractListQuerySchema = z.object({
  client: z.string().trim().max(100).optional(),
  clientType: z.enum(CONTRACT_CLIENT_TYPES).optional(),
  type: z.enum(CONTRACT_TYPES).optional(),
  status: z.enum(CONTRACT_STATUSES).optional(),
  ownerUserId: z.string().trim().max(100).optional(),
  renewalWithinDays: z.string().trim().regex(/^\d+$/, "renewalWithinDays must be a number").max(6).optional(),
  search: z.string().trim().max(200).optional(),
  includeInactive: z.string().trim().max(10).optional(),
  page: z.string().trim().max(20).optional(),
  limit: z.string().trim().max(20).optional(),
}).passthrough();

/** CON 03 (Step 4) — send a contract for DocuSign signature. Body is optional; the signer/template
 *  details are provider-side once the live integration lands (pending CPS). */
export const sendForSignatureSchema = z.object({
  signerEmail: z.string().trim().email().max(200).optional(),
  signerName: z.string().trim().max(200).optional(),
  templateId: z.string().trim().max(200).optional(),
}).passthrough();

/** CON 04 (Step 5) — approve a renewal (A-pt5 gate) before it is sent via the DocuSign seam. */
export const approveRenewalSchema = z.object({
  note: z.string().trim().max(2000).optional(),
}).passthrough();

/** CON 08 (Step 6) — manually record the clinicians assigned to a contract (A-pt10). */
export const setAssignedCliniciansSchema = z.object({
  assignedClinicians: z.array(
    z.object({
      clinicianId: z.string().trim().min(1, "clinicianId is required").max(100),
      name: z.string().trim().max(200).optional(),
      note: z.string().trim().max(500).optional(),
    })
  ).max(500),
});

/** CON 10 (Step 5, M04 side) — set the renewal discussion date + presentation status/outcome. */
export const renewalPresentationSchema = z.object({
  renewalDiscussionDate: z.string().trim().max(50).nullable().optional(),
  renewalPresentationStatus: z.enum(CONTRACT_RENEWAL_PRESENTATION_STATUSES).optional(),
  outcome: z.string().trim().max(255).optional(),
  notes: z.string().trim().max(2000).optional(),
}).refine(
  (d) =>
    d.renewalDiscussionDate !== undefined ||
    d.renewalPresentationStatus !== undefined ||
    d.outcome !== undefined ||
    d.notes !== undefined,
  { message: "Provide at least one renewal field to update" }
);
