// @ts-nocheck
import crypto from "crypto";
import { hashEmail, encryptEmail, decryptEmail } from "../lib/crypto.js";
import { Request, Response, NextFunction } from "express";
import { logger } from "../lib/logger.js";
/**
 * authController.ts - Module 01 Authentication & User Management
 *
 * Built on PostgreSQL + Prisma (users table) + JWT + bcryptjs + CASL
 */

import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import { rateLimit, ipKeyGenerator } from "express-rate-limit";
import { v4 as uuidv4 } from "uuid";
import { prisma } from "../lib/prisma.js";
import { query } from "../config/db.js";
import { Role } from "@prisma/client";
import { revokeToken, cleanupRevokedTokens } from "../services/revocationService.js";
import { getRequestIp, logAudit, logAuditTx } from "../middleware/auditLogger.js";
import authConfig from "../config/authConfig.js";
import { setCsrfCookie, clearCsrfCookie, generateCsrfToken } from "../middleware/csrf.js";
import { recordFailedLogin, recordFailedAttempt, clearFailedLogin, getClientIp, normalizeIp, getLockStatus, isCaptchaRequired } from "../middleware/authRateLimiter.js";
import { sendWelcomeEmail } from "../utils/sendEmail.js";
import {
  resolveClinicianIdForUser,
  linkUserToClinician,
  unlinkUserFromClinician,
} from "../lib/clinicianLink.js";
import { verifyCaptcha } from "../lib/captcha/index.js";
import { sendServerError } from "../lib/sendServerError.js";
import { runGdprAnonymise } from "../scripts/gdpr-anonymise.js";
import { runDocumentRetentionPurge } from "../services/documentRetentionService.js";
import { safeEqualSecret } from "../lib/safeEqualSecret.js";

const PASSWORD_ROUNDS = 12;
// Constant-work dummy bcrypt hash for unknown email timing attack mitigation (AUTH 01)
const DUMMY_BCRYPT_HASH = "$2a$12$e8uk7vWk7/sQx1y7bM9r3uDqM5i3pG7w6K3H8Y6N0W7z3vM9r3uDq";

/**
 * Validate password against configured password complexity policy (AUTH 02, Review N5)
 */
export function validatePasswordPolicy(password: string): { valid: boolean; reason?: string } {
  const policy = authConfig.passwordPolicy;
  if (!password || typeof password !== "string") {
    return { valid: false, reason: "Password is required" };
  }
  if (password.length < policy.minLength) {
    return { valid: false, reason: `Password must be at least ${policy.minLength} characters long` };
  }
  if (policy.requireUppercase && !/[A-Z]/.test(password)) {
    return { valid: false, reason: "Password must contain at least one uppercase letter" };
  }
  if (policy.requireLowercase && !/[a-z]/.test(password)) {
    return { valid: false, reason: "Password must contain at least one lowercase letter" };
  }
  if (policy.requireNumber && !/[0-9]/.test(password)) {
    return { valid: false, reason: "Password must contain at least one number" };
  }
  if (policy.requireSpecialChar && !/[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]/.test(password)) {
    return { valid: false, reason: "Password must contain at least one special character" };
  }
  return { valid: true };
}

const ROLE_REDIRECTS: Record<string, string> = {
  super_admin: "/dashboard/super-admin",
  director: "/dashboard/director",
  ops_manager: "/dashboard/ops-manager",
  finance: "/dashboard/finance",
  compliance_training: "/dashboard/compliance",
  training: "/dashboard/compliance",
  workforce: "/dashboard/workforce",
  clinician: "/portal/clinician",
};

/* ── CAPTCHA Verification is delegated to lib/captcha (AUTH 05) ────── */

/* ── User formatting & sanitization helpers ────────────────────────── */
function sanitizeUser(user: any) {
  if (!user) return null;
  const {
    passwordHash,
    password,
    password_hash,
    emailEncrypted,
    email_encrypted,
    emailHash,
    email_hash,
    passwordResetTokenHash,
    password_reset_token_hash,
    passwordResetTokenExpiresAt,
    password_reset_token_expires_at,
    ...safeUser
  } = user;
  let email = user.email;
  if (emailEncrypted) {
    try {
      email = decryptEmail(emailEncrypted, user?.id, { fieldName: "emailEncrypted", recordId: user?.id });
    } catch {
      email = user.email;
    }
  }
  return {
    ...safeUser,
    email,
    _id: user.id || user._id,
    id: user.id || user._id,
    name: user.fullName || user.name,
    fullName: user.fullName || user.name,
  };
}

async function buildAuthUser(user: any, isFirstLogin?: boolean) {
  const clinicianId =
    user.role === "clinician" ? await resolveClinicianIdForUser(user) : null;

  const roleStr = String(user.role || "");
  let email = user.email;
  if (user.emailEncrypted) {
    try {
      email = decryptEmail(user.emailEncrypted, user?.id, { fieldName: "emailEncrypted", recordId: user?.id });
    } catch {
      email = user.email;
    }
  }

  return {
    id: user.id || user._id,
    _id: user.id || user._id,
    name: user.fullName || user.name,
    fullName: user.fullName || user.name,
    email,
    role: user.role,
    isActive: user.isActive ?? true,
    clinicianId,
    mustChangePassword: isFirstLogin !== undefined ? isFirstLogin : (user.mustChangePassword ?? (user.lastLoginAt === null)),
    redirectTo: ROLE_REDIRECTS[roleStr] || "/",
  };
}

export const signToken = (id: string, tv: number = 0, jti: string = crypto.randomUUID()) =>
  jwt.sign({ id, tv, jti }, process.env.JWT_SECRET as string, {
    expiresIn: (authConfig.session.jwtExpiresIn as any) || "8h",
  });

/* ── Rate Limiter for Login ───────────────────────────────────────── */
export const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: (req: Request) => getClientIp(req),
  skipSuccessfulRequests: true,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  validate: false,
  handler: (req: Request, res: Response) => {
    res.status(429).json({ message: "Too many failed login attempts." });
  },
});

/* ── POST /api/auth/login ─────────────────────────────────────────── */
export const login = async (req: Request, res: Response) => {
  try {
    const { email, password, recaptchaToken, rememberMe } = req.body;

    if (!email || !password) {
      return res.status(400).json({ message: "Email and password are required" });
    }

    const clientIp = getClientIp(req);

    const normalizedEmail = String(email).trim().toLowerCase();
    const emailHashVal = hashEmail(normalizedEmail);

    // Provider-agnostic CAPTCHA verification (AUTH 05 / R7)
    const captchaRequired = await isCaptchaRequired(clientIp, emailHashVal);
    if (captchaRequired) {
      if (!recaptchaToken) {
        return res.status(400).json({
          code: "CAPTCHA_REQUIRED",
          message: "CAPTCHA verification is required. Please complete the CAPTCHA.",
          captchaRequired: true,
        });
      }
      const captchaValid = await verifyCaptcha(recaptchaToken, clientIp, "login");
      if (!captchaValid) {
        await logAudit(req, "LOGIN_RECAPTCHA_FAILED", "User", {
          detail: "CAPTCHA verification failed for login attempt",
          status: "fail",
        });
        return res.status(400).json({
          code: "CAPTCHA_INVALID",
          message: "CAPTCHA verification failed. Please try again.",
          captchaRequired: true,
        });
      }
    } else if (recaptchaToken) {
      const captchaValid = await verifyCaptcha(recaptchaToken, clientIp, "login");
      if (!captchaValid) {
        return res.status(400).json({
          code: "CAPTCHA_INVALID",
          message: "CAPTCHA verification failed. Please try again.",
        });
      }
    }

    // Query user from local PostgreSQL users table strictly by emailHash (AUTH 01, AUTH 13 / Review #13)
    const user = await prisma.user.findFirst({
      where: { emailHash: emailHashVal },
    });

    // Constant-work password verification: run bcrypt comparison even if user does not exist (AUTH 01)
    const hashToCompare = user ? user.passwordHash : DUMMY_BCRYPT_HASH;
    const passwordMatches = await bcrypt.compare(String(password), hashToCompare);

    if (!user || !passwordMatches) {
      const ipKey = `ip:${normalizeIp(clientIp)}`;
      const accountKey = `account:${emailHashVal}`;

      const ipResult = await recordFailedAttempt(ipKey, "ip");
      const accountResult = await recordFailedAttempt(accountKey, "account");

      const isBlocked = ipResult.blocked || accountResult.blocked;
      const minAttemptsLeft = Math.min(ipResult.attemptsLeft, accountResult.attemptsLeft);
      const blockedUntil = ipResult.blockedUntil || accountResult.blockedUntil || null;
      const retryAfterSeconds = Math.max(ipResult.retryAfterSeconds, accountResult.retryAfterSeconds || 0);

      await logAudit(req, "LOGIN_FAILED", "User", {
        detail: `Failed login attempt (Attempts left: ${minAttemptsLeft})`,
        status: "fail",
      });

      return res.status(401).json({
        message: "Invalid email or password",
        attemptsLeft: minAttemptsLeft,
        blocked: Boolean(isBlocked),
        blockedUntil,
        retryAfterSeconds,
        captchaRequired: Boolean(isBlocked) || minAttemptsLeft === 0,
      });
    }

    if (user.isActive === false) {
      await logAudit(req, "LOGIN_BLOCKED", "User", {
        resourceId: user.id,
        detail: "Login attempt on deactivated account",
        status: "fail",
      });
      return res.status(403).json({
        code: "ACCOUNT_DEACTIVATED",
        message: "Account is deactivated. Contact admin.",
      });
    }

    // Clear failed login tracking for this IP and account (AUTH 05 / Review #8)
    await clearFailedLogin(`ip:${normalizeIp(clientIp)}`);
    await clearFailedLogin(`account:${emailHashVal}`);

    // Check if this is the user's first login
    const isFirstLogin = user.lastLoginAt === null;

    // Update lastLoginAt
    const updatedUser = await prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });

    const authContext = {
      ...updatedUser,
      _id: updatedUser.id,
      name: updatedUser.fullName,
    };

    req.user = authContext;

    await logAudit(req, "LOGIN", "User", {
      resourceId: user.id,
      detail: `${user.fullName} logged in (${user.role})`,
    });

    const token = signToken(user.id, updatedUser.tokenVersion ?? user.tokenVersion ?? 0);
    const authUser = await buildAuthUser(authContext, isFirstLogin);
    (req as any).user = authUser;

    // Set httpOnly cookie if cookie auth enabled (AUTH 01, AUTH 04)
    if (authConfig.features.enableCookieAuth) {
      const cookieOpts: any = {
        httpOnly: authConfig.cookies.httpOnly,
        secure: authConfig.cookies.secure,
        sameSite: authConfig.cookies.sameSite,
        path: authConfig.cookies.path || "/",
        domain: authConfig.cookies.domain,
      };
      // If rememberMe is true, set 8h maxAge; if false/omitted, omit maxAge (pure browser session cookie)
      if (rememberMe === true) {
        cookieOpts.maxAge = authConfig.cookies.maxAge;
      }
      res.cookie(authConfig.cookies.name, token, cookieOpts);
    }

    let csrfToken: string | undefined;
    if (authConfig.features.enableCsrfValidation) {
      csrfToken = generateCsrfToken(req, res);
    }

    const responseBody: any = {
      success: true,
      user: authUser,
    };
    if (csrfToken) {
      responseBody.csrfToken = csrfToken;
    }
    if (authConfig.returnTokenInBody) {
      responseBody.token = token;
    }

    return res.status(200).json(responseBody);
  } catch (error: any) {
    return sendServerError(req, res, error, "login");
  }
};

/* ── GET /api/auth/lock-status ────────────────────────────────────── */
export const getLockStatusHandler = async (req: Request, res: Response) => {
  const clientIp = getClientIp(req);
  const status = await getLockStatus(clientIp);
  return res.json(status);
};

/* ── GET /api/auth/captcha-config ─────────────────────────────────── */
export const getCaptchaConfigHandler = async (req: Request, res: Response) => {
  const clientIp = getClientIp(req);
  const provider = (process.env.CAPTCHA_PROVIDER as any) || authConfig.captcha.provider || "mock";
  let siteKey = "";
  if (provider === "google_recaptcha_v3") {
    siteKey = process.env.RECAPTCHA_SITE_KEY || "";
  } else if (provider === "cloudflare_turnstile") {
    siteKey = process.env.TURNSTILE_SITE_KEY || "";
  } else if (provider === "hcaptcha") {
    siteKey = process.env.HCAPTCHA_SITE_KEY || "";
  } else {
    siteKey = "mock-site-key";
  }

  const required = await isCaptchaRequired(clientIp);

  return res.json({
    provider,
    siteKey,
    required,
  });
};

/* ── GET /api/auth/me ─────────────────────────────────────────────── */
export const getMe = async (req: Request, res: Response) => {
  return res.json({ success: true, user: await buildAuthUser(req.user) });
};

/* ── POST /api/auth/logout ────────────────────────────────────────── */
export const logout = async (req: Request, res: Response) => {
  let token: string | undefined;
  if (req.headers.authorization?.startsWith("Bearer ")) {
    token = req.headers.authorization.split(" ")[1];
  } else if ((req as any).cookies && (req as any).cookies[authConfig.cookies.name]) {
    token = (req as any).cookies[authConfig.cookies.name];
  }

  if (token) {
    try {
      const decoded = jwt.verify(token, process.env.JWT_SECRET as string) as jwt.JwtPayload & {
        jti?: string;
        exp?: number;
      };
      if (decoded.jti) {
        const expiresAt = decoded.exp ? new Date(decoded.exp * 1000) : new Date(Date.now() + 8 * 3600 * 1000);
        await revokeToken(decoded.jti, expiresAt);
        cleanupRevokedTokens().catch(() => {});
      }
    } catch {
      // Ignore token decoding/verification errors during logout revocation
    }
  }

  try {
    if (req.user) {
      await logAudit(req, "LOGOUT", "User", {
        resourceId: req.user._id || req.user.id,
        detail: `${req.user.name || req.user.fullName} logged out`,
      });
    }
  } catch (err: any) {
    logger.error("Failed to audit logout event", { error: err?.message || err });
  }

  res.clearCookie(authConfig.cookies.name, {
    httpOnly: authConfig.cookies.httpOnly,
    secure: authConfig.cookies.secure,
    sameSite: authConfig.cookies.sameSite,
    path: authConfig.cookies.path || "/",
    domain: authConfig.cookies.domain,
  });

  // Re-issue new CSRF token bound to pre-auth visitor identity (AUTH 04 / R6)
  delete (req as any).user;
  let csrfToken: string | undefined;
  if (authConfig.features.enableCsrfValidation) {
    csrfToken = generateCsrfToken(req, res);
  }

  return res.json({
    success: true,
    message: "Logged out successfully",
    csrfToken,
  });
};

/* ── GET /api/auth/users ──────────────────────────────────────────── */
export const getAllUsers = async (req: Request, res: Response) => {
  try {
    const { role } = req.query;
    const where: any = {};

    if (role && typeof role === "string") {
      let mappedRole = role.toLowerCase().trim();
      if (mappedRole === "training") mappedRole = "compliance_training";
      where.role = mappedRole as Role;
    }

    const users = await prisma.user.findMany({
      where,
      orderBy: { createdAt: "desc" },
    });

    const formattedUsers = await Promise.all(
      users.map(async (u) => {
        const safe = sanitizeUser(u);
        if (safe.role === "clinician") {
          safe.clinicianId = await resolveClinicianIdForUser(safe);
        }
        return safe;
      })
    );

    return res.json({ success: true, users: formattedUsers });
  } catch (error: any) {
    return sendServerError(req, res, error, "getAllUsers");
  }
};

/* ── GET /api/auth/users/:id ──────────────────────────────────────── */
export const getUserById = async (req: Request, res: Response) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.params.id },
    });

    if (!user) return res.status(404).json({ message: "User not found" });

    const safe = sanitizeUser(user);
    if (safe.role === "clinician") {
      safe.clinicianId = await resolveClinicianIdForUser(safe);
    }
    return res.json({ success: true, user: safe });
  } catch (error: any) {
    return sendServerError(req, res, error, "getUserById");
  }
};

/* ── POST /api/auth/users ─────────────────────────────────────────── */
export const createUser = async (req: Request, res: Response) => {
  try {
    const { name, email, password, role } = req.body;
    const userName = name || req.body.fullName;

    if (!userName || !email || !role) {
      return res.status(400).json({ message: "All fields required" });
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const emailHashVal = hashEmail(normalizedEmail);
    const emailEncryptedVal = encryptEmail(normalizedEmail);

    const existingUser = await prisma.user.findFirst({
      where: { emailHash: emailHashVal },
    });

    if (existingUser) {
      return res.status(400).json({ message: "Email already registered" });
    }

    let mappedRole = String(role).trim().toLowerCase();
    if (mappedRole === "training") mappedRole = "compliance_training";

    if (password !== undefined && password !== null && String(password).trim() !== "") {
      const policyCheck = validatePasswordPolicy(String(password));
      if (!policyCheck.valid) {
        return res.status(400).json({ message: policyCheck.reason });
      }
    }

    const rawSetPasswordToken = crypto.randomBytes(32).toString("hex");
    const tokenHash = crypto.createHash("sha256").update(rawSetPasswordToken).digest("hex");
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours

    const initialPassword = password ? String(password) : crypto.randomBytes(32).toString("hex");
    const hashedPassword = await bcrypt.hash(initialPassword, PASSWORD_ROUNDS);

    const user = await prisma.$transaction(async (tx) => {
      const u = await tx.user.create({
        data: {
          id: uuidv4(),
          fullName: String(userName).trim(),
          email: normalizedEmail,
          emailHash: emailHashVal,
          emailEncrypted: emailEncryptedVal,
          passwordHash: hashedPassword,
          passwordResetTokenHash: tokenHash,
          passwordResetTokenExpiresAt: expiresAt,
          role: mappedRole as Role,
          isActive: true,
        },
      });

      await logAuditTx(tx, req, "CREATE_USER", "User", {
        resourceId: u.id,
        detail: `Created user ${u.fullName} with role ${u.role}`,
        after: { name: u.fullName, email: u.email, role: u.role, isActive: u.isActive },
      });

      return u;
    });

    try {
      if (process.env.DISABLE_INTEGRATIONS !== "true") {
        await sendWelcomeEmail({
          name: user.fullName,
          email: user.email,
          setPasswordToken: rawSetPasswordToken,
          role: user.role,
        });
      }
    } catch (emailError: any) {
      logger.warn({ err: emailError }, "[createUser EMAIL WARNING]");
    }

    const linkedClinicianId =
      req.body?.linkedClinicianId ?? req.body?.clinicianId ?? req.body?.clinician_id;
    if (user.role === "clinician" && linkedClinicianId) {
      await linkUserToClinician(user.id, linkedClinicianId);
    }

    const safe = sanitizeUser(user);
    if (safe.role === "clinician") {
      safe.clinicianId = await resolveClinicianIdForUser(user);
    }
    return res.status(201).json({
      success: true,
      user: safe,
      ...(process.env.NODE_ENV === "test" ? { _testSetPasswordToken: rawSetPasswordToken } : {}),
    });
  } catch (error: any) {
    return sendServerError(req, res, error, "createUser");
  }
};

/* ── PUT /api/auth/users/:id ──────────────────────────────────────── */
export const updateUser = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { name, email, role, isActive, password } = req.body;

    const existingUser = await prisma.user.findUnique({
      where: { id },
    });

    if (!existingUser) return res.status(404).json({ message: "User not found" });

    const dataToUpdate: any = {};

    if (typeof name === "string" && name.trim()) {
      dataToUpdate.fullName = name.trim();
    }

    if (typeof email === "string" && email.trim()) {
      const normalizedEmail = email.trim().toLowerCase();
      if (normalizedEmail !== existingUser.email) {
        const emailHashVal = hashEmail(normalizedEmail);
        const duplicate = await prisma.user.findFirst({
          where: { emailHash: emailHashVal },
        });
        if (duplicate && duplicate.id !== id) {
          return res.status(400).json({ message: "Email already registered" });
        }
        dataToUpdate.email = normalizedEmail;
        dataToUpdate.emailHash = emailHashVal;
        dataToUpdate.emailEncrypted = encryptEmail(normalizedEmail, id);
      }
    }

    if (typeof role === "string" && role.trim()) {
      let mappedRole = role.trim().toLowerCase();
      if (mappedRole === "training") mappedRole = "compliance_training";
      dataToUpdate.role = mappedRole as Role;
      if (dataToUpdate.role !== existingUser.role) {
        dataToUpdate.tokenVersion = { increment: 1 };
      }
    }

    if (typeof isActive === "boolean") {
      dataToUpdate.isActive = isActive;
      if (isActive !== existingUser.isActive) {
        dataToUpdate.tokenVersion = { increment: 1 };
      }
    }

    if (password !== undefined && password !== null) {
      const policyCheck = validatePasswordPolicy(String(password));
      if (!policyCheck.valid) {
        return res.status(400).json({ message: policyCheck.reason });
      }
      dataToUpdate.passwordHash = await bcrypt.hash(String(password), PASSWORD_ROUNDS);
      dataToUpdate.tokenVersion = { increment: 1 };
    }

    const actorId = (req as any).user?.id || (req as any).user?._id || null;

    // Check for self-targeting: caller cannot deactivate or demote themselves (AUTH 11 / Review N6)
    const isDemotingSelf =
      actorId &&
      actorId === id &&
      dataToUpdate.role !== undefined &&
      dataToUpdate.role !== existingUser.role;
    const isDeactivatingSelf =
      actorId &&
      actorId === id &&
      dataToUpdate.isActive === false &&
      existingUser.isActive === true;

    if (isDemotingSelf || isDeactivatingSelf) {
      return res.status(400).json({
        success: false,
        message:
          existingUser.role === "super_admin"
            ? "Cannot demote or deactivate your own Super Administrator account."
            : "Cannot demote or deactivate your own account.",
      });
    }

    // Check if target user is a super_admin being demoted or deactivated (AUTH 11 / Review N6)
    const isDemotingSuperAdmin =
      existingUser.role === "super_admin" &&
      dataToUpdate.role !== undefined &&
      dataToUpdate.role !== "super_admin";
    const isDeactivatingSuperAdmin =
      existingUser.role === "super_admin" &&
      dataToUpdate.isActive === false &&
      existingUser.isActive === true;

    const updatedUser = await prisma.$transaction(async (tx) => {
      if (isDemotingSuperAdmin || isDeactivatingSuperAdmin) {
        const otherActiveSuperAdmins = await tx.user.count({
          where: { role: "super_admin", isActive: true, NOT: { id } },
        });
        if (otherActiveSuperAdmins < 1) {
          const err: any = new Error("Operation denied: At least one other active Super Administrator must remain.");
          err.statusCode = 400;
          throw err;
        }
      }

      const u = await tx.user.update({
        where: { id },
        data: dataToUpdate,
      });

      await logAuditTx(tx, req, "UPDATE_USER", "User", {
        resourceId: u.id,
        detail: `Updated user ${u.fullName}`,
        before: { name: existingUser.fullName, email: existingUser.email, role: existingUser.role, isActive: existingUser.isActive },
        after: { name: u.fullName, email: u.email, role: u.role, isActive: u.isActive },
      });

      return u;
    });

    const linkedClinicianId =
      req.body?.linkedClinicianId ?? req.body?.clinicianId ?? req.body?.clinician_id;
    const effectiveRole = dataToUpdate.role || existingUser.role;

    if (linkedClinicianId === null || linkedClinicianId === "") {
      if (effectiveRole === "clinician") {
        await unlinkUserFromClinician(id);
      }
    } else if (linkedClinicianId) {
      await linkUserToClinician(id, linkedClinicianId);
    }

    const safe = sanitizeUser(updatedUser);
    if (effectiveRole === "clinician") {
      safe.clinicianId = await resolveClinicianIdForUser(updatedUser);
    }
    return res.json({ success: true, user: safe });
  } catch (error: any) {
    if (error.statusCode === 400) {
      return res.status(400).json({ success: false, message: error.message });
    }
    return sendServerError(req, res, error, "updateUser");
  }
};

/* ── PATCH /api/auth/users/:id/deactivate ─────────────────────────── */
export const deactivateUser = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const actorId = (req as any).user?.id || (req as any).user?._id || null;

    if (actorId && actorId === id) {
      return res.status(400).json({
        success: false,
        message: "Cannot deactivate your own account.",
      });
    }

    const existing = await prisma.user.findUnique({ where: { id } });
    if (!existing) return res.status(404).json({ success: false, message: "User not found" });

    const updated = await prisma.$transaction(async (tx) => {
      if (existing.role === "super_admin" && existing.isActive) {
        const otherActiveSuperAdmins = await tx.user.count({
          where: { role: "super_admin", isActive: true, NOT: { id } },
        });
        if (otherActiveSuperAdmins < 1) {
          const err: any = new Error("Operation denied: At least one other active Super Administrator must remain.");
          err.statusCode = 400;
          throw err;
        }
      }

      const u = await tx.user.update({
        where: { id },
        data: {
          isActive: false,
          deactivatedAt: new Date(),
          deactivatedBy: actorId,
          tokenVersion: { increment: 1 },
        },
      });

      await logAuditTx(tx, req, "DEACTIVATE_USER", "User", {
        resourceId: id,
        detail: `Deactivated user ${existing.fullName} (${existing.role})`,
        before: { isActive: existing.isActive, deactivatedAt: existing.deactivatedAt },
        after: { isActive: false, deactivatedAt: u.deactivatedAt, deactivatedBy: actorId },
      });

      return u;
    });

    try {
      await query(`UPDATE clinicians SET is_active = false, updated_at = NOW() WHERE user_id = $1::uuid`, [id]);
    } catch (_) {}

    return res.status(200).json({
      success: true,
      message: "User deactivated successfully",
      user: sanitizeUser(updated),
    });
  } catch (error: any) {
    if (error.statusCode === 400) {
      return res.status(400).json({ success: false, message: error.message });
    }
    return sendServerError(req, res, error, "deactivateUser");
  }
};

/* ── PATCH /api/auth/users/:id/reactivate ─────────────────────────── */
export const reactivateUser = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const actorId = (req as any).user?.id || (req as any).user?._id || null;

    const existing = await prisma.user.findUnique({ where: { id } });
    if (!existing) return res.status(404).json({ success: false, message: "User not found" });

    const updated = await prisma.$transaction(async (tx) => {
      const u = await tx.user.update({
        where: { id },
        data: {
          isActive: true,
          deactivatedAt: null,
          deactivatedBy: null,
          tokenVersion: { increment: 1 },
        },
      });

      await logAuditTx(tx, req, "REACTIVATE_USER", "User", {
        resourceId: id,
        detail: `Reactivated user ${existing.fullName} (${existing.role})`,
        before: { isActive: existing.isActive, deactivatedAt: existing.deactivatedAt },
        after: { isActive: true, deactivatedAt: null, deactivatedBy: null },
      });

      return u;
    });

    try {
      await query(`UPDATE clinicians SET is_active = true, updated_at = NOW() WHERE user_id = $1::uuid`, [id]);
    } catch (_) {}



    return res.status(200).json({
      success: true,
      message: "User reactivated successfully",
      user: sanitizeUser(updated),
    });
  } catch (error: any) {
    return sendServerError(req, res, error, "reactivateUser");
  }
};

/* ── GET /api/auth/users/:id/export ───────────────────────────────── */
export const exportUserData = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const existing = await prisma.user.findUnique({
      where: { id },
      include: {
        auditLogs: {
          take: 500,
          orderBy: { createdAt: "desc" },
        },
      },
    });

    if (!existing) return res.status(404).json({ success: false, message: "User not found" });

    // Gather clinician profile
    let clinician: any = null;
    let shifts: any[] = [];
    let timesheets: any[] = [];
    let leaves: any[] = [];
    let complianceDocs: any[] = [];
    let supervisions: any[] = [];
    let cppe: any = null;

    // 1. Clinician Profile with explicit DSAR allowlist (AUTH 12 / Review #14)
    try {
      const clinRes = await query(
        `SELECT id, user_id, full_name, clinician_type, gphc_number, smart_card,
                phone, email, address_line1, address_line2, city, postcode,
                emergency_contacts, contract_type, notice_period, working_hours,
                start_date, end_date, specialisms, systems_in_use, is_active,
                created_at, updated_at
         FROM clinicians WHERE user_id = $1::uuid LIMIT 1`,
        [id]
      );
      clinician = clinRes.rows[0] || null;
    } catch (_) {}

    const clinicianId = clinician?.id;

    if (clinicianId) {
      // 2. Shifts with explicit allowlist (omits commercial rates, total_value, internal override notes)
      try {
        const shiftsRes = await query(
          `SELECT id, clinician_id, practice_id, date, day_of_week, start_time,
                  end_time, hours, clinical_system, status, is_cover, project_code,
                  service_code, created_at
           FROM shifts WHERE clinician_id::text = $1 LIMIT 500`,
          [String(clinicianId)]
        );
        shifts = shiftsRes.rows || [];
      } catch (_) {}

      // 3. Timesheets with explicit allowlist (omits xero invoice IDs and billing flags)
      try {
        const tsRes = await query(
          `SELECT id, clinician_id, month, year, status, submitted_at,
                  approved_at, total_hours, created_at, updated_at
           FROM timesheets WHERE clinician_id::text = $1 LIMIT 500`,
          [String(clinicianId)]
        );
        timesheets = tsRes.rows || [];
      } catch (_) {}

      // 4. Leave entries with explicit allowlist
      try {
        const leaveRes = await query(
          `SELECT id, clinician_id, leave_type, contract, start_date, end_date,
                  days, approved, approved_at, notes, created_at
           FROM clinician_leave_entries WHERE clinician_id = $1::uuid LIMIT 500`,
          [clinicianId]
        );
        leaves = leaveRes.rows || [];
      } catch (_) {}

      // 5. Compliance docs with explicit allowlist (omits internal storage_path, bucket, reviewer user IDs)
      try {
        const compRes = await query(
          `SELECT d.id, d.clinician_id, d.doc_name, d.doc_key, d.status, d.file_name,
                  d.expiry_date::text AS expiry_date, d.mandatory, d.no_file_on_record,
                  d.uploaded_at, d.approved_at, d.rejected_at, d.reject_reason, d.created_at,
                  COALESCE((SELECT json_agg(json_build_object(
                      'id', c.id, 'name', c.name, 'status', c.status, 'file_name', c.file_name,
                      'expiry_date', c.expiry_date, 'uploaded_at', c.uploaded_at) ORDER BY c.created_at)
                    FROM compliance_certificates c WHERE c.document_id = d.id), '[]') AS certificates
           FROM clinician_compliance_docs d WHERE d.clinician_id = $1::uuid LIMIT 500`,
          [clinicianId]
        );
        complianceDocs = compRes.rows || [];
      } catch (_) {}

      // 6. Supervision and CPPE (TRN 01, 05, 09). Left out: clinical cases, which describe patients, the
      //    ids of other users, and internal storage paths.
      try {
        const supRes = await query(
          `SELECT id, scheduled_date::text AS scheduled_date, to_char(empty_month, 'YYYY-MM') AS empty_month, type, status, status_reason, rag_status, notes,
                  legacy_fields->'actionItems' AS action_items, reflection_status,
                  reflection_shared_on::text AS reflection_shared_on, reflection_text, reflection_submitted_at,
                  reflection_doc_name, created_at
           FROM supervisions WHERE clinician_id = $1::uuid ORDER BY scheduled_date LIMIT 500`,
          [clinicianId]
        );
        supervisions = supRes.rows || [];
      } catch (_) {}
      try {
        const cppeRes = await query(
          `SELECT enrolled, exempt, completed, exempt_reason, start_date::text AS start_date, max_days,
                  course_months, days_used_before, legacy_fields->>'enrolledAt' AS enrolled_at,
                  legacy_fields->>'completedAt' AS completed_at, legacy_fields->'progressPct' AS progress_pct,
                  legacy_fields->'modules' AS modules, legacy_fields->>'notes' AS notes
           FROM cppe_records WHERE clinician_id = $1::uuid`,
          [clinicianId]
        );
        cppe = cppeRes.rows[0] || null;
      } catch (_) {}
    }

    // Also gather audit logs from app_records where they were actor or target
    let activityLogs: any[] = [];
    try {
      const actRes = await query(
        `SELECT id, data, created_at FROM app_records 
         WHERE model = 'audit_log' AND (data->>'userId' = $1 OR data->>'user' = $1 OR data->>'resourceId' = $1)
         ORDER BY created_at DESC LIMIT 500`,
        [id]
      );
      activityLogs = actRes.rows || [];
    } catch (_) {}

    await logAudit(req, "DSAR_EXPORT", "User", {
      resourceId: id,
      detail: `Exported complete personal data bundle for user ${existing.fullName} (DSAR)`,
      status: "success",
    });

    const exportBundle = {
      exportMetadata: {
        exportedAt: new Date().toISOString(),
        exportedBy: (req as any).user?.id || (req as any).user?._id || "system",
        complianceStandard: "GDPR Article 15 (Right of Access / DSAR)",
        userId: id,
      },
      profile: sanitizeUser(existing),
      clinicianProfile: clinician,
      shifts,
      timesheets,
      leaves,
      complianceDocuments: complianceDocs,
      supervisions,
      cppe,
      auditHistory: existing.auditLogs,
      activityTrail: activityLogs,
    };

    return res.status(200).json({
      success: true,
      data: exportBundle,
    });
  } catch (error: any) {
    return sendServerError(req, res, error, "exportUserData");
  }
};

/* ── POST /api/auth/users/:id/anonymise ────────────────────────────── */
export const anonymiseUser = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const actorId = (req as any).user?.id || (req as any).user?._id || null;

    if (actorId && actorId === id) {
      return res.status(400).json({
        success: false,
        message: "Cannot anonymise your own account.",
      });
    }

    const existing = await prisma.user.findUnique({ where: { id } });
    if (!existing) return res.status(404).json({ success: false, message: "User not found" });

    const anonymisedEmail = `anonymised-${id.substring(0, 8)}@redacted.local`;
    const updatedUser = await prisma.$transaction(async (tx) => {
      if (existing.role === "super_admin" && existing.isActive) {
        const otherActiveSuperAdmins = await tx.user.count({
          where: { role: "super_admin", isActive: true, NOT: { id } },
        });
        if (otherActiveSuperAdmins < 1) {
          const err: any = new Error("Operation denied: At least one other active Super Administrator must remain.");
          err.statusCode = 400;
          throw err;
        }
      }

      const u = await tx.user.update({
        where: { id },
        data: {
          fullName: "Anonymised User",
          email: anonymisedEmail,
          emailHash: hashEmail(anonymisedEmail),
          emailEncrypted: encryptEmail(anonymisedEmail),
          passwordHash: "",
          isActive: false,
          tokenVersion: { increment: 1 },
        },
      });

      await logAuditTx(tx, req, "GDPR_ANONYMISE", "User", {
        resourceId: id,
        detail: "User anonymised for GDPR compliance",
        before: { name: existing.fullName, email: existing.email, role: existing.role },
        after: { name: u.fullName, email: u.email, role: u.role, isActive: u.isActive },
      });

      return u;
    });

    try {
      await query(
        `UPDATE clinicians 
         SET full_name = 'Anonymised User', 
             email = $1, 
             phone = NULL, 
             address_line1 = NULL,
             address_line2 = NULL,
             city = NULL,
             postcode = NULL,
             updated_at = NOW() 
         WHERE user_id = $2::uuid`,
        [anonymisedEmail, id]
      );
    } catch (_) {}



    return res.json({ success: true, message: "User anonymised successfully" });
  } catch (error: any) {
    if (error.statusCode === 400) {
      return res.status(400).json({ success: false, message: error.message });
    }
    return sendServerError(req, res, error, "anonymiseUser");
  }
};

/* ── POST & GET /api/auth/cron/anonymise-leavers ──────────────────── */
export const cronAnonymiseLeavers = async (req: Request, res: Response) => {
  const authHeader = req.headers.authorization;
  const expectedHeader = process.env.CRON_SECRET ? `Bearer ${process.env.CRON_SECRET}` : undefined;
  if (!safeEqualSecret(authHeader, expectedHeader)) {
    return res.status(401).json({ success: false, error: "Unauthorized" });
  }

  try {
    const result = await runGdprAnonymise({ execute: true, silent: true });
    // §10.7 — the same retention job also purges expired client documents.
    // GATED OFF by default pending CPS approval (GDPR processor decision): the document
    // purge only runs when DOCUMENT_RETENTION_PURGE_ENABLED is explicitly "true". When it
    // is off the user-anonymisation path above still runs; no document deletion is attempted.
    const documentPurgeEnabled =
      String(process.env.DOCUMENT_RETENTION_PURGE_ENABLED ?? "").trim().toLowerCase() === "true";
    const documentPurge = documentPurgeEnabled
      ? await runDocumentRetentionPurge({ silent: true })
      : { skipped: true as const, reason: "DOCUMENT_RETENTION_PURGE_ENABLED is not enabled" };
    return res.json({
      success: true,
      eligibleCount: result.eligibleCount,
      anonymisedCount: result.anonymisedCount,
      cutoffDate: result.cutoffDate,
      anonymiseAfterYears: result.anonymiseAfterYears,
      documentPurge,
    });
  } catch (error: any) {
    return sendServerError(req, res, error, "cronAnonymiseLeavers");
  }
};

/* ── POST /api/auth/change-password ───────────────────────────────── */
export const changePassword = async (req: Request, res: Response) => {
  try {
    const oldPassword = req.body.oldPassword || req.body.currentPassword;
    const { newPassword } = req.body;
    const userId = req.user?._id || req.user?.id;

    const existingUser = await prisma.user.findUnique({ where: { id: userId } });
    if (!existingUser) return res.status(404).json({ message: "User not found" });

    if (!oldPassword) {
      return res.status(400).json({ message: "Current password is required" });
    }

    const passwordMatches = await bcrypt.compare(String(oldPassword), existingUser.passwordHash);
    if (!passwordMatches) {
      return res.status(401).json({ message: "Current password is incorrect" });
    }

    const hashedPassword = await bcrypt.hash(String(newPassword), PASSWORD_ROUNDS);
    const updatedUser = await prisma.$transaction(async (tx) => {
      const u = await tx.user.update({
        where: { id: userId },
        data: {
          passwordHash: hashedPassword,
          tokenVersion: { increment: 1 },
        },
      });

      await logAuditTx(tx, req, "CHANGE_PASSWORD", "User", {
        resourceId: userId,
        detail: `${existingUser.fullName} changed their password`,
      });

      return u;
    });

    const newJti = crypto.randomUUID();
    const newToken = signToken(userId, updatedUser.tokenVersion, newJti);

    if (authConfig.features.enableCookieAuth) {
      const cookieOpts: any = {
        httpOnly: authConfig.cookies.httpOnly,
        secure: authConfig.cookies.secure,
        sameSite: authConfig.cookies.sameSite,
        path: authConfig.cookies.path || "/",
        domain: authConfig.cookies.domain,
      };
      res.cookie(authConfig.cookies.name, newToken, cookieOpts);
    }

    req.user = {
      ...updatedUser,
      _id: updatedUser.id,
      name: updatedUser.fullName,
    };

    let csrfToken: string | undefined;
    if (authConfig.features.enableCsrfValidation) {
      csrfToken = generateCsrfToken(req, res);
    }

    return res.json({
      success: true,
      message: "Password changed successfully",
      token: newToken,
      csrfToken,
    });
  } catch (error: any) {
    return sendServerError(req, res, error, "changePassword");
  }
};

/* ── PUT /api/auth/users/:id/password ─────────────────────────────── */
export const adminChangeUserPassword = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { password } = req.body;

    const existingUser = await prisma.user.findUnique({ where: { id } });
    if (!existingUser) return res.status(404).json({ message: "User not found" });

    const hashedPassword = await bcrypt.hash(String(password), PASSWORD_ROUNDS);
    await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id },
        data: {
          passwordHash: hashedPassword,
          tokenVersion: { increment: 1 },
        },
      });

      await logAuditTx(tx, req, "ADMIN_CHANGE_PASSWORD", "User", {
        resourceId: id,
        detail: `Admin (${req.user?.name || req.user?.fullName}) changed password for user ${existingUser.fullName}`,
      });
    });

    return res.json({ success: true, message: "Password updated successfully" });
  } catch (error: any) {
    return sendServerError(req, res, error, "adminChangeUserPassword");
  }
};

/* ── POST /api/auth/set-password (AUTH 03 / Review #21) ─────────────── */
export const setPassword = async (req: Request, res: Response) => {
  try {
    const { token, password } = req.body;
    if (!token || typeof token !== "string" || !password || typeof password !== "string") {
      return res.status(400).json({ message: "Token and password are required" });
    }

    if (password.length < 8) {
      return res.status(400).json({ message: "Password must be at least 8 characters long" });
    }

    const tokenHash = crypto.createHash("sha256").update(token.trim()).digest("hex");

    const user = await prisma.user.findFirst({
      where: {
        passwordResetTokenHash: tokenHash,
        passwordResetTokenExpiresAt: {
          gt: new Date(),
        },
      },
    });

    if (!user) {
      return res.status(400).json({ message: "Invalid or expired set-password token" });
    }

    const newHashedPassword = await bcrypt.hash(password, PASSWORD_ROUNDS);

    await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: {
          passwordHash: newHashedPassword,
          passwordResetTokenHash: null,
          passwordResetTokenExpiresAt: null,
          tokenVersion: { increment: 1 },
        },
      });

      await logAuditTx(tx, req, "SET_PASSWORD", "User", {
        resourceId: user.id,
        detail: `Password set via one-time activation token for user ${user.fullName}`,
      });
    });



    return res.json({
      success: true,
      message: "Password set successfully. You may now log in.",
    });
  } catch (error: any) {
    return sendServerError(req, res, error, "setPassword");
  }
};
