import { Request } from "express";
import { logAudit } from "../middleware/auditLogger.js";
import { raiseEvent } from "./rotaEvents.js";

export type BlockCode = "RESTRICTED" | "COMPLIANCE" | "GAP_COVERED" | "DOUBLE_BOOKING";

export interface BlockedSlot {
  clinician_id?: string | null;
  practice_id?: string | null;
  date?: string | null;
  shift_id?: string | null;
  gap_id?: string | null;
  missing?: string[];
}

/**
 * Module 05 / AUTH 09 — every booking that is refused is written to the audit log with the user (from
 * the request) and the reason. The one place for this, whichever endpoint or rule refuses it. An attempt to
 * book a restricted clinician also raises an alert (ROT 05).
 */
export async function logBlockedBooking(req: Request, code: BlockCode, reason: string, slot: BlockedSlot): Promise<void> {
  await logAudit(req as any, "BOOKING_BLOCKED", "Shift", {
    resourceId: slot.shift_id || slot.gap_id || null,
    clinician_id: slot.clinician_id,
    detail: `Booking blocked: ${reason}`,
    status: "blocked",
    after: { code, reason, ...slot },
  });
  if (code === "RESTRICTED") await raiseRestrictedBookingAlert(req, reason, slot);
}

/**
 * ASSUMPTION: Module 12 has not decided who gets this alert, so it goes to the roles that make bookings. Never to
 * the clinician, who may not see the reason (§10 pt8).
 */
async function raiseRestrictedBookingAlert(req: Request, reason: string, slot: BlockedSlot): Promise<void> {
  const user = (req as any).user || {};
  await raiseEvent(
    "restricted_booking_attempt", { roles: ["super_admin", "ops_manager", "workforce"] },
    `A restricted clinician could not be booked${slot.date ? ` for ${slot.date}` : ""}: ${reason}`,
    { clinicianId: slot.clinician_id, practiceId: slot.practice_id, date: slot.date || null, attemptedBy: String(user._id || user.id || ""), reason }
  );
}
