/**
 * backend/lib/leaveSerializer.ts
 *
 * Central Leave Balance Serializer with recursive deep key scan (AUTH 08).
 * Ensures clinician responses never contain entitlement, balance, remaining, or taken days/hours.
 * Preserves Date, Decimal, Buffer, BigInt, and primitive values untouched.
 */

import { Request, Response, NextFunction } from "express";

const REDACTED_KEY_PATTERN = /^(balances?|leavebalances?|albalances?|annualleavebalances?|entitlements?|annualentitlements?|totalentitlements?|entitlementdays|daysentitlement|entitlementhours|hoursentitlement|remaining|remainingdays|daysremaining|remaininghours|hoursremaining|remainingleave|takendays|daystaken|takenhours|hourstaken|totaltaken|taken|allowances?|annualleaveallowance|accrued|accrueddays|daysaccrued|accruedhours|hoursaccrued|carryover|broughtforward)$/i;

export function shouldRedactKey(key: string): boolean {
  return REDACTED_KEY_PATTERN.test(key.replace(/[-_]/g, ""));
}

function isPlainObject(val: unknown): boolean {
  if (val === null || typeof val !== "object") return false;
  if (val instanceof Date) return false;
  if (typeof Buffer !== "undefined" && Buffer.isBuffer(val)) return false;
  if ((val as any).constructor && (val as any).constructor.name === "Decimal") return false;
  const proto = Object.getPrototypeOf(val);
  return proto === null || proto === Object.prototype;
}

/**
 * Deep scan and redact leave balance fields recursively
 */
export function sanitizeLeavePayload<T = any>(data: T, userRole?: string): T {
  // Only clinicians have balances redacted; management users see full data
  if (userRole !== "clinician") {
    return data;
  }

  if (data === null || data === undefined) {
    return data;
  }

  // Primitive types, Dates, Buffers, BigInt, and non-plain objects returned untouched
  if (typeof data !== "object") {
    return data;
  }

  if (data instanceof Date) {
    return data;
  }

  if (Array.isArray(data)) {
    return data.map((item) => sanitizeLeavePayload(item, userRole)) as unknown as T;
  }

  if (!isPlainObject(data)) {
    return data;
  }

  const cleaned: any = {};
  for (const [key, value] of Object.entries(data as Record<string, any>)) {
    if (shouldRedactKey(key)) {
      // Omit the sensitive balance/entitlement field entirely
      continue;
    }
    cleaned[key] = sanitizeLeavePayload(value, userRole);
  }
  return cleaned as T;
}

/**
 * Express Middleware: intercepts res.json on leave routes and sanitizes responses for clinicians
 */
export function leaveBalanceRedactionMiddleware(req: Request, res: Response, next: NextFunction) {
  const originalJson = res.json.bind(res);

  res.json = function (body: any) {
    const role = (req as any).user?.role;
    const sanitized = sanitizeLeavePayload(body, role);
    return originalJson(sanitized);
  };

  next();
}
