/**
 * backend/lib/leaveSerializer.ts
 *
 * Central Leave Balance Serializer with recursive deep key scan (AUTH 08).
 * Ensures clinician responses never contain entitlement, balance, remaining, or taken days/hours.
 */

import { Request, Response, NextFunction } from "express";

const REDACTED_KEY_PATTERN = /^(balances?|leavebalances?|albalances?|annualleavebalances?|entitlements?|annualentitlements?|totalentitlements?|entitlementdays|daysentitlement|entitlementhours|hoursentitlement|remaining|remainingdays|daysremaining|remaininghours|hoursremaining|remainingleave|takendays|daystaken|takenhours|hourstaken|totaltaken|taken|allowances?|annualleaveallowance|accrued|accrueddays|daysaccrued|accruedhours|hoursaccrued|carryover|broughtforward)$/i;

export function shouldRedactKey(key: string): boolean {
  return REDACTED_KEY_PATTERN.test(key.replace(/[-_]/g, ""));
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

  if (Array.isArray(data)) {
    return data.map((item) => sanitizeLeavePayload(item, userRole)) as unknown as T;
  }

  if (typeof data === "object") {
    const cleaned: any = {};
    for (const [key, value] of Object.entries(data)) {
      if (shouldRedactKey(key)) {
        // Omit the sensitive balance/entitlement field entirely
        continue;
      }
      cleaned[key] = sanitizeLeavePayload(value, userRole);
    }
    return cleaned as T;
  }

  return data;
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
