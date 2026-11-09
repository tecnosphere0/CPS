import { Request, Response, NextFunction } from "express";
import { doubleCsrf } from "csrf-csrf";
import { authConfig } from "../config/authConfig.js";

const {
  generateCsrfToken: doubleCsrfGenerate,
  validateRequest: doubleCsrfValidate,
} = doubleCsrf({
  getSecret: () => process.env.CSRF_SECRET || process.env.JWT_SECRET || "cps_csrf_secret_min_32_characters_long",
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
  getSessionIdentifier: () => "",
});

export const generateCsrfToken = (req: Request, res: Response): string => {
  return doubleCsrfGenerate(req, res);
};

export const setCsrfCookie = (res: Response, req?: Request): string => {
  const dummyReq = req || ({ cookies: {}, headers: {} } as any);
  return doubleCsrfGenerate(dummyReq, res);
};

export const clearCsrfCookie = (res: Response): void => {
  res.clearCookie(authConfig.csrf.cookieName || "XSRF-TOKEN", {
    secure: authConfig.cookies.secure,
    sameSite: authConfig.cookies.sameSite,
    path: "/",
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
