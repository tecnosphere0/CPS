import { Request, Response, NextFunction } from "express";
import crypto from "crypto";
import { authConfig } from "../config/authConfig.js";
import { safeEqualSecret } from "../lib/safeEqualSecret.js";

export const generateCsrfToken = (): string => {
  return crypto.randomBytes(32).toString("hex");
};

export const setCsrfCookie = (res: Response, token?: string): string => {
  const csrfToken = token || generateCsrfToken();
  res.cookie(authConfig.csrf.cookieName, csrfToken, {
    httpOnly: false, // Must be readable by client
    secure: authConfig.cookies.secure,
    sameSite: authConfig.cookies.sameSite,
    maxAge: authConfig.cookies.maxAge,
    domain: authConfig.cookies.domain,
  });
  return csrfToken;
};

export const clearCsrfCookie = (res: Response): void => {
  res.clearCookie(authConfig.csrf.cookieName, {
    secure: authConfig.cookies.secure,
    sameSite: authConfig.cookies.sameSite,
    domain: authConfig.cookies.domain,
  });
};

export const csrfProtection = (req: Request, res: Response, next: NextFunction) => {
  if (!authConfig.features.enableCsrfValidation) {
    return next();
  }

  // Safe HTTP methods do not require CSRF
  const safeMethods = ["GET", "HEAD", "OPTIONS"];
  if (safeMethods.includes(req.method.toUpperCase())) {
    return next();
  }

  // Only enforce CSRF for cookie-authenticated requests.
  // Bearer token requests (e.g. from mobile or SPA with localStorage) are inherently immune to CSRF.
  const hasAuthCookie = (req as any).cookies && (req as any).cookies[authConfig.cookies.name];
  const hasBearerHeader = req.headers.authorization && req.headers.authorization.startsWith("Bearer ");

  // If the request uses Bearer token and NOT cookie authentication, bypass CSRF
  if (hasBearerHeader) {
    return next();
  }

  // If request is unauthenticated (e.g. login or public endpoints), bypass CSRF
  if (!hasAuthCookie) {
    return next();
  }

  // Cookie-authenticated mutation: require matching CSRF token (AUTH 15: timing-safe comparison)
  const expectedToken = (req as any).cookies[authConfig.csrf.cookieName];
  const providedToken =
    req.headers[authConfig.csrf.headerName.toLowerCase()] ||
    req.headers["x-csrf-token"] ||
    req.headers["x-xsrf-token"] ||
    (req.body && (req.body._csrf || req.body.csrfToken));

  if (!safeEqualSecret(providedToken, expectedToken)) {
    return res.status(403).json({
      code: "CSRF_TOKEN_INVALID",
      message: "Invalid or missing CSRF token",
    });
  }

  return next();
};
