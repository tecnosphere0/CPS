import { Request } from "express";
import { logAudit } from "../middleware/auditLogger.js";

export type BlockCode = "RESTRICTED" | "COMPLIANCE" | "GAP_COVERED";

/**
 * Module 05 / AUTH 09 — every booking that is refused is written to the audit log with the user (from
 * the request) and the reason. The one place for this, whichever endpoint or rule refuses it.
 */
export const logBlockedBooking = (
  req: Request,
  code: BlockCode,
  reason: string,
  slot: { clinician_id?: string | null; practice_id?: string | null; date?: string | null; shift_id?: string | null; gap_id?: string | null; missing?: string[] }
) =>
  logAudit(req as any, "BOOKING_BLOCKED", "Shift", {
    resourceId: slot.shift_id || slot.gap_id || null,
    clinician_id: slot.clinician_id,
    detail: `Booking blocked: ${reason}`,
    status: "blocked",
    after: { code, reason, ...slot },
  });
