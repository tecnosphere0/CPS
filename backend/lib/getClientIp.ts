/**
 * backend/lib/getClientIp.ts
 *
 * Single shared helper for extracting client IP (AUTH 09, AUTH 05).
 * Strictly relies on Express req.ip (governed by the app's `trust proxy` setting)
 * rather than reading unverified X-Forwarded-For headers directly.
 * Strips IPv6 IPv4-mapped prefix `::ffff:` for consistent IPv4 representation.
 */

import { Request } from "express";

/**
 * Normalizes an IP string by stripping IPv6 mapping prefix `::ffff:`
 */
export function normalizeIp(ip: string): string {
  if (!ip) return "127.0.0.1";
  const trimmed = ip.trim();
  if (trimmed.startsWith("::ffff:")) {
    return trimmed.slice(7);
  }
  if (trimmed === "::1") {
    return "127.0.0.1";
  }
  return trimmed;
}

/**
 * Extracts client IP from Express request, falling back to socket address or default.
 * NEVER reads raw X-Forwarded-For directly; relies on Express `req.ip` which enforces
 * `trust proxy` configuration safely.
 */
export function getClientIp(req?: Request | null): string {
  if (!req) return "127.0.0.1";
  const rawIp = req.ip || req.socket?.remoteAddress || "127.0.0.1";
  return normalizeIp(rawIp);
}

export default getClientIp;
