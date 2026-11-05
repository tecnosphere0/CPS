/**
 * middleware/authRateLimiter.ts
 *
 * Implements AUTH 05:
 * "After 5 failed login attempts in 15 minutes from one IP address,
 * the user must complete a CAPTCHA and the IP is temporarily blocked."
 *
 * Tracks failed attempts and temporary lockouts per IP according to authConfig.
 */

import { Request, Response, NextFunction } from "express";
import authConfig from "../config/authConfig.js";

interface AttemptRecord {
  count: number;
  firstAttemptAt: number;
  blockedUntil: number | null;
}

const failedAttempts = new Map<string, AttemptRecord>();

// Periodic cleanup every 15 minutes
const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [ip, record] of failedAttempts.entries()) {
    if (
      record.blockedUntil && record.blockedUntil < now &&
      now - record.firstAttemptAt > authConfig.rateLimiting.windowMs
    ) {
      failedAttempts.delete(ip);
    } else if (!record.blockedUntil && now - record.firstAttemptAt > authConfig.rateLimiting.windowMs) {
      failedAttempts.delete(ip);
    }
  }
}, 15 * 60 * 1000);

if (cleanupTimer.unref) {
  cleanupTimer.unref();
}

export function getClientIp(req: Request): string {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) {
    return forwarded.split(",")[0].trim();
  }
  return req.ip || req.socket.remoteAddress || "127.0.0.1";
}

export function recordFailedLogin(ip: string): { blocked: boolean; attemptsLeft: number } {
  const now = Date.now();
  const record = failedAttempts.get(ip) || { count: 0, firstAttemptAt: now, blockedUntil: null };

  // Reset if window has elapsed and not currently blocked
  if (!record.blockedUntil && now - record.firstAttemptAt > authConfig.rateLimiting.windowMs) {
    record.count = 0;
    record.firstAttemptAt = now;
  }

  record.count += 1;

  if (record.count >= authConfig.rateLimiting.maxFailedAttempts) {
    record.blockedUntil = now + authConfig.rateLimiting.blockDurationMs;
    failedAttempts.set(ip, record);
    return { blocked: true, attemptsLeft: 0 };
  }

  failedAttempts.set(ip, record);
  return {
    blocked: false,
    attemptsLeft: Math.max(0, authConfig.rateLimiting.maxFailedAttempts - record.count),
  };
}

export function clearFailedLogin(ip: string): void {
  failedAttempts.delete(ip);
}

export function isIpBlocked(ip: string): boolean {
  const record = failedAttempts.get(ip);
  if (!record || !record.blockedUntil) return false;
  if (Date.now() > record.blockedUntil) {
    record.blockedUntil = null;
    record.count = 0;
    return false;
  }
  return true;
}

/**
 * Express middleware to enforce IP block on sensitive auth routes
 */
export const authRateLimiter = (req: Request, res: Response, next: NextFunction) => {
  const ip = getClientIp(req);
  if (isIpBlocked(ip)) {
    const record = failedAttempts.get(ip);
    const retrySecs = record?.blockedUntil
      ? Math.ceil((record.blockedUntil - Date.now()) / 1000)
      : 900;

    res.set("Retry-After", String(retrySecs));
    return res.status(429).json({
      status: "error",
      code: "ACCOUNT_TEMPORARILY_BLOCKED",
      message: "Too many failed login attempts. Your IP has been temporarily blocked for 15 minutes.",
      retryAfterSeconds: retrySecs,
      requiresCaptcha: true,
    });
  }
  next();
};

export default authRateLimiter;
