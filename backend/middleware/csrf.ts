import crypto from "crypto";
import { Request, Response, NextFunction } from "express";
import { doubleCsrf } from "csrf-csrf";
import jwt from "jsonwebtoken";
import { authConfig } from "../config/authConfig.js";

export function validateCsrfSecret(secretVal?: string): string {
  const secret = secretVal !== undefined ? secretVal : process.env.CSRF_SECRET;
  if (!secret || secret.trim().length < 32) {
    throw new Error("[BOOT] CSRF_SECRET environment variable is required and must be at least 32 characters long.");
  }
  const trimmed = secret.trim();
  const lower = trimmed.toLowerCase();
  if (
    lower.includes("your_") ||
    lower.includes("changeme") ||
    lower.includes("change_me") ||
    lower.includes("placeholder")
  ) {
    throw new Error("[BOOT] CSRF_SECRET contains a placeholder value. Set a cryptographically secure secret.");
  }
  return trimmed;
}

export const VISITOR_COOKIE_NAME = "cps_visitor_id";

export function getSessionIdentifier(req: Request): string {
  // 1. Authenticated user ID if present on req.user
  const authUser = (req as any).user;
  if (authUser?.id || authUser?._id) {
    return String(authUser.id || authUser._id);
  }

  // 2. Bound authenticated user ID from auth cookie if present
  const authCookie = (req as any).cookies?.[authConfig.cookies.name];
  if (authCookie && typeof authCookie === "string") {
    try {
      const decoded = jwt.decode(authCookie) as any;
      if (decoded?.id) {
        return String(decoded.id);
      }
    } catch {}
  }

  // 3. Bound per-visitor cookie ID for pre-auth routes
  const cookies = (req as any).cookies || {};
  if (cookies[VISITOR_COOKIE_NAME] && typeof cookies[VISITOR_COOKIE_NAME] === "string" && cookies[VISITOR_COOKIE_NAME].trim() !== "") {
    return String(cookies[VISITOR_COOKIE_NAME]).trim();
  }

  // 4. Request-scoped visitor ID (pre-auth route fallback)
  let visitorId = (req as any).visitorId;
  if (!visitorId || typeof visitorId !== "string" || visitorId.trim() === "") {
    visitorId = crypto.randomUUID();
    (req as any).visitorId = visitorId;
  }

  // If response object is available and headers not sent, attach the visitor cookie
  const res = (req as any).res as Response | undefined;
  if (res && typeof res.cookie === "function" && !res.headersSent) {
    res.cookie(VISITOR_COOKIE_NAME, visitorId, {
      httpOnly: true,
      sameSite: authConfig.cookies.sameSite,
      secure: authConfig.cookies.secure,
      path: "/",
      domain: authConfig.cookies.domain,
    });
  }

  return visitorId;
}

const {
  generateCsrfToken: doubleCsrfGenerate,
  validateRequest: doubleCsrfValidate,
} = doubleCsrf({
  getSecret: () => validateCsrfSecret(),
  cookieName: authConfig.csrf.cookieName || "XSRF-TOKEN",
  cookieOptions: {
    httpOnly: false,
    sameSite: authConfig.cookies.sameSite,
    secure: authConfig.cookies.secure,
    path: "/",
    domain: authConfig.cookies.domain,
  },
  size: 64,
  ignoredMethods: ["GET", "HEAD", "OPTIONS"],
  getCsrfTokenFromRequest: (req: Request) => {
    return (
      (req.headers[authConfig.csrf.headerName.toLowerCase()] as string) ||
      (req.headers["x-csrf-token"] as string) ||
      (req.headers["x-xsrf-token"] as string) ||
      (req.body && (req.body._csrf || req.body.csrfToken))
    );
  },
  getSessionIdentifier,
});

export const generateCsrfToken = (req: Request, res: Response, options?: any): string => {
  (req as any).res = res;
  getSessionIdentifier(req);
  return doubleCsrfGenerate(req, res, { overwrite: true, ...options });
};

export const setCsrfCookie = (res: Response, req?: Request): string => {
  const dummyReq = req || ({ cookies: {}, headers: {} } as any);
  (dummyReq as any).res = res;
  getSessionIdentifier(dummyReq);
  return doubleCsrfGenerate(dummyReq, res, { overwrite: true });
};

export const clearCsrfCookie = (res: Response): void => {
  res.clearCookie(authConfig.csrf.cookieName || "XSRF-TOKEN", {
    secure: authConfig.cookies.secure,
    sameSite: authConfig.cookies.sameSite,
    path: "/",
    domain: authConfig.cookies.domain,
  });
  res.clearCookie(VISITOR_COOKIE_NAME, {
    secure: authConfig.cookies.secure,
    sameSite: authConfig.cookies.sameSite,
    path: "/",
    domain: authConfig.cookies.domain,
  });
};

export const csrfProtection = (req: Request, res: Response, next: NextFunction) => {
  (req as any).res = res;
  if (!authConfig.features.enableCsrfValidation) {
    return next();
  }

  // Safe HTTP methods do not require CSRF
  const safeMethods = ["GET", "HEAD", "OPTIONS"];
  if (safeMethods.includes(req.method.toUpperCase())) {
    return next();
  }

  // Pure Bearer requests (e.g. mobile, external APIs, test suites) bypass CSRF.
  // Requests with the auth cookie MUST pass CSRF.
  const hasAuthCookie = (req as any).cookies && (req as any).cookies[authConfig.cookies.name];
  const hasBearerHeader = req.headers.authorization && req.headers.authorization.startsWith("Bearer ");

  if (hasBearerHeader && !hasAuthCookie) {
    return next();
  }

  if (!hasAuthCookie && !hasBearerHeader) {
    const hasCsrfCookie = (req as any).cookies && (req as any).cookies[authConfig.csrf.cookieName || "XSRF-TOKEN"];
    const hasCsrfHeader = req.headers["x-csrf-token"] || req.headers["x-xsrf-token"];
    if (!hasCsrfCookie && !hasCsrfHeader) {
      return next();
    }
  }

  const isValid = doubleCsrfValidate(req);
  if (!isValid) {
    return res.status(403).json({
      code: "CSRF_TOKEN_INVALID",
      message: "Invalid or missing CSRF token",
    });
  }

  return next();
};
