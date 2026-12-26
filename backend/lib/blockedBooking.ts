import { randomUUID } from "crypto";
import { Request } from "express";
import { query } from "../config/db.js";
import { logAudit } from "../middleware/auditLogger.js";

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
 * The event for Module 12, in the notification store that exists today. ASSUMPTION: Module 12 has not decided
 * who gets it, so it goes to the roles that make bookings. Never to the clinician, who may not see the reason
 * (§10 pt8). The booking is refused and logged whether or not the alert can be stored.
 */
async function raiseRestrictedBookingAlert(req: Request, reason: string, slot: BlockedSlot): Promise<void> {
  const user = (req as any).user || {};
  const now = new Date().toISOString();
  const data = {
    type: "restricted_booking_attempt",
    audience: "admin",
    roles: ["super_admin", "ops_manager", "workforce"],
    clinicianId: slot.clinician_id, practiceId: slot.practice_id, date: slot.date || null,
    attemptedBy: String(user._id || user.id || ""),
    reason,
    message: `A restricted clinician could not be booked${slot.date ? ` for ${slot.date}` : ""}: ${reason}`,
    read: false,
    createdAt: now,
  };
  try {
    await query(
      `INSERT INTO app_records (model, id, data, created_at, updated_at) VALUES ('notification', $1, $2, NOW(), NOW())`,
      [randomUUID(), JSON.stringify(data)]
    );
  } catch (err: any) {
    console.error("[ROTA] The restricted booking alert could not be stored:", err.message);
  }
}
