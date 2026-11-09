/**
 * middleware/authRateLimiter.ts
 *
 * Implements AUTH 05:
 * "After 5 failed login attempts in 15 minutes from one IP address,
 * the user must complete a CAPTCHA and the IP is temporarily blocked."
 *
 * Server-side source of truth for lockout window and rate limiting.
 */

import { Request, Response, NextFunction } from "express";
import authConfig from "../config/authConfig.js";

export interface AttemptRecord {
  count: number;
  firstAttemptAt: number;
  blockedUntil: number | null;
}

export interface LockStatus {
  locked: boolean;
  blockedUntil: string | null;
  retryAfterSeconds: number;
}

const failedAttempts = new Map<string, AttemptRecord>();

export function cleanExpiredAttempts(now: number = Date.now()): void {
  for (const [ip, record] of failedAttempts.entries()) {
    if (record.blockedUntil && record.blockedUntil <= now) {
      failedAttempts.delete(ip);
    } else if (!record.blockedUntil && now - record.firstAttemptAt > authConfig.rateLimiting.windowMs) {
      failedAttempts.delete(ip);
    }
  }
}

// Periodic cleanup of expired entries
const cleanupTimer = setInterval(() => {
  cleanExpiredAttempts();
}, 5 * 60 * 1000);

if (cleanupTimer.unref) {
  cleanupTimer.unref();
}

/**
 * Extracts real client IP safely using Express's trust proxy configuration.
 */
export function getClientIp(req: Request): string {
  return req.ip || req.socket.remoteAddress || "127.0.0.1";
}

/**
 * Returns the caller's lockout status. Calling this NEVER modifies or extends the block.
 */
export function getLockStatus(ip: string): LockStatus {
  const record = failedAttempts.get(ip);
  if (!record || !record.blockedUntil) {
    return { locked: false, blockedUntil: null, retryAfterSeconds: 0 };
  }

  const now = Date.now();
  if (now >= record.blockedUntil) {
    // Lock window has expired; reset record
    record.blockedUntil = null;
    record.count = 0;
    return { locked: false, blockedUntil: null, retryAfterSeconds: 0 };
  }

  const retryAfterSeconds = Math.max(1, Math.ceil((record.blockedUntil - now) / 1000));
  return {
    locked: true,
    blockedUntil: new Date(record.blockedUntil).toISOString(),
    retryAfterSeconds,
  };
}

export function isIpBlocked(ip: string): boolean {
  return getLockStatus(ip).locked;
}

/**
 * Determines whether CAPTCHA is required for a given IP address (AUTH 05).
 * Required when:
 * 1. A real CAPTCHA provider is configured (google_recaptcha_v3, turnstile, hcaptcha), OR
 * 2. The IP address has accumulated failed attempts up to the threshold or is currently locked.
 */
export function isCaptchaRequired(ip: string): boolean {
  const provider = process.env.CAPTCHA_PROVIDER || "mock";
  if (provider !== "mock") {
    return true; // Enforced for real external CAPTCHA providers
  }
  const status = getLockStatus(ip);
  if (status.locked) {
    return true;
  }
  const record = failedAttempts.get(ip);
  if (record && record.count >= authConfig.rateLimiting.maxFailedAttempts) {
    return true;
  }
  return false;
}

/**
 * Records a failed login attempt.
 * When the 5th attempt arrives, sets blockedUntil = now + blockDurationMs ONCE.
 * Subsequent attempts during the block DO NOT extend or restart the block.
 */
export function recordFailedLogin(ip: string): {
  blocked: boolean;
  attemptsLeft: number;
  blockedUntil: string | null;
  retryAfterSeconds: number;
} {
  const now = Date.now();
  const record = failedAttempts.get(ip) || { count: 0, firstAttemptAt: now, blockedUntil: null };

  // If already locked and not expired, DO NOT extend or restart the block
  if (record.blockedUntil && now < record.blockedUntil) {
    const remainingSecs = Math.max(1, Math.ceil((record.blockedUntil - now) / 1000));
    return {
      blocked: true,
      attemptsLeft: 0,
      blockedUntil: new Date(record.blockedUntil).toISOString(),
      retryAfterSeconds: remainingSecs,
    };
  }

  // If previous block expired, or 15m window passed, reset counter
  if (record.blockedUntil && now >= record.blockedUntil) {
    record.count = 0;
    record.firstAttemptAt = now;
    record.blockedUntil = null;
  } else if (!record.blockedUntil && now - record.firstAttemptAt > authConfig.rateLimiting.windowMs) {
    record.count = 0;
    record.firstAttemptAt = now;
  }

  record.count += 1;

  if (record.count >= authConfig.rateLimiting.maxFailedAttempts) {
    // 5th failed attempt: set blockedUntil ONCE
    record.blockedUntil = now + authConfig.rateLimiting.blockDurationMs;
    failedAttempts.set(ip, record);
    const retryAfterSeconds = Math.ceil(authConfig.rateLimiting.blockDurationMs / 1000);
    return {
      blocked: true,
      attemptsLeft: 0,
      blockedUntil: new Date(record.blockedUntil).toISOString(),
      retryAfterSeconds,
    };
  }

  failedAttempts.set(ip, record);
  return {
    blocked: false,
    attemptsLeft: Math.max(0, authConfig.rateLimiting.maxFailedAttempts - record.count),
    blockedUntil: null,
    retryAfterSeconds: 0,
  };
}

export function clearFailedLogin(ip: string): void {
  failedAttempts.delete(ip);
}

export function getActiveLockedIps(): string[] {
  const now = Date.now();
  const locked: string[] = [];
  for (const [ip, record] of failedAttempts.entries()) {
    if (record.blockedUntil && record.blockedUntil > now) {
      locked.push(ip);
    }
  }
  return locked;
}

export function resetAllFailedLogins(): void {
  failedAttempts.clear();
}

/**
 * Express middleware to enforce IP block on sensitive auth routes.
 * Returns 429 with standard Retry-After header and detailed lockout response.
 */
export const authRateLimiter = (req: Request, res: Response, next: NextFunction) => {
  const ip = getClientIp(req);
  const status = getLockStatus(ip);

  if (status.locked) {
    res.set("Retry-After", String(status.retryAfterSeconds));
    return res.status(429).json({
      success: false,
      status: "error",
      code: "ACCOUNT_TEMPORARILY_BLOCKED",
      message: "Too many failed login attempts.",
      blockedUntil: status.blockedUntil,
      retryAfterSeconds: status.retryAfterSeconds,
      captchaRequired: true,
      requiresCaptcha: true,
    });
  }
  next();
};

export default authRateLimiter;
