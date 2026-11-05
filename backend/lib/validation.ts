/**
 * lib/validation.ts
 *
 * Zod schema definitions and validation middleware for Module 01 routes.
 * Enforces strict input validation and sanitization prior to any database operation.
 */

import { z } from "zod";
import { Request, Response, NextFunction } from "express";

// ─── AUTH SCHEMAS ────────────────────────────────────────────────────────────
export const loginSchema = z.object({
  email: z.string().trim().email("Invalid email address").toLowerCase(),
  password: z.string().min(1, "Password is required"),
  recaptchaToken: z.string().optional(),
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

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().optional(),
    oldPassword: z.string().optional(),
    newPassword: z.string().min(6, "Password must be at least 6 characters long"),
  })
  .refine((data) => data.currentPassword || data.oldPassword, {
    message: "Current password is required",
    path: ["currentPassword"],
  });

export const createUserSchema = z.object({
  email: z.string().trim().email("Invalid email address").toLowerCase(),
  password: z.string().min(6, "Password must be at least 6 characters long"),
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
  password: z.string().min(6).optional(),
  linkedClinicianId: z.string().nullable().optional(),
  clinicianId: z.string().nullable().optional(),
  clinician_id: z.string().nullable().optional(),
});

export const adminResetPasswordSchema = z.object({
  password: z.string().min(6, "Password must be at least 6 characters long"),
});

export const idParamSchema = z.object({
  id: z.string().min(1, "ID is required"),
});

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
});

// ─── VALIDATION MIDDLEWARE ───────────────────────────────────────────────────
export const validateBody = (schema: z.ZodSchema) => {
  return async (req: Request, res: Response, next: NextFunction) => {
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
};

export const validateParams = (schema: z.ZodSchema) => {
  return async (req: Request, res: Response, next: NextFunction) => {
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
};

export const validateQuery = (schema: z.ZodSchema) => {
  return async (req: Request, res: Response, next: NextFunction) => {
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
};
