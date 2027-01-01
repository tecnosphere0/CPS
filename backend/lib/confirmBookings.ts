/**
 * Module 05 ROT 03 / ROT 06 — confirms the provisional bookings of one client's month together. Each of them goes
 * through the checks that confirming a single shift does: the restriction block and the pre-start checklist. One
 * that is refused stays provisional and is listed with the reason; the others are confirmed.
 */
import { Request } from "express";
import { inTransaction, query } from "../config/db.js";
import { logAudit } from "../middleware/auditLogger.js";
import { lockBookings, Refusal, refuseConfirming, refuseRestricted } from "./bookingRules.js";
import { londonToday } from "./dateOnly.js";
import type { RotaClient } from "./rotaAccess.js";
import { bookingsOf } from "./rotaSending.js";

export interface NotConfirmed { shift_id: string; date: string; clinician_id: string; clinician_name: string | null; practice_name: string | null; reason: string }

const CHANGED = "This shift was changed a moment ago";

export async function confirmBookings(req: Request, client: RotaClient, month: number, year: number) {
  const waiting = (await bookingsOf(client.id, month, year)).filter((s) => s.clinician_id && s.booking_status !== "confirmed");
  const today = londonToday();

  // The answer is the same for all shifts of a clinician (at a practice), and a refusal is logged and alerted once.
  const answers = new Map<string, Refusal | null>();
  const once = async (key: string, check: () => Promise<Refusal | null>) => {
    if (!answers.has(key)) answers.set(key, await check());
    return answers.get(key) ?? null;
  };
  const allowed: any[] = [];
  const not_confirmed: NotConfirmed[] = [];
  const refuse = (s: any, reason: string) => not_confirmed.push({
    shift_id: s.id, date: s.date, clinician_id: s.clinician_id, clinician_name: s.clinician_name ?? null, practice_name: s.practice_name ?? null, reason,
  });
  for (const s of waiting) {
    const slot = { clinician_id: s.clinician_id, practice_id: s.practice_id, date: s.date, start_time: s.start_time, end_time: s.end_time, shift_id: s.id };
    // As for one shift: a past shift that was worked can still be confirmed.
    const refused = (s.date >= today ? await once(`restricted|${s.clinician_id}|${s.practice_id}`, () => refuseRestricted(req, slot)) : null)
      ?? (await once(`checklist|${s.clinician_id}`, () => refuseConfirming(req, slot)));
    if (refused) refuse(s, refused.message);
    else allowed.push(s);
  }

  const confirmed: string[] = await inTransaction(async () => {
    await lockBookings(allowed.map((s) => s.clinician_id));
    // Only when it is still the booking that was checked.
    const { rows } = await query(
      `UPDATE shifts s SET booking_status = 'confirmed', compliance_checked = true, updated_at = NOW()
         FROM unnest($1::uuid[], $2::text[], $3::text[], $4::date[]) AS c(id, clinician_id, practice_id, date)
        WHERE s.id = c.id AND s.clinician_id = c.clinician_id AND s.practice_id = c.practice_id AND s.date = c.date
          AND s.status IN ('working', 'cover') AND s.booking_status <> 'confirmed'
        RETURNING s.id`,
      [allowed.map((s) => s.id), allowed.map((s) => s.clinician_id), allowed.map((s) => s.practice_id), allowed.map((s) => s.date)]
    );
    return rows.map((r: any) => r.id);
  });
  const done = new Set(confirmed);
  for (const s of allowed) if (!done.has(s.id)) refuse(s, CHANGED);

  if (confirmed.length) {
    await logAudit(req as any, "CONFIRM_SHIFTS", "Shift", {
      detail: `${confirmed.length} provisional shifts of ${client.name} for ${month}/${year} confirmed`,
      before: { booking_status: "provisional", shifts: confirmed }, after: { booking_status: "confirmed", shifts: confirmed, not_confirmed: not_confirmed.length },
    });
  }
  return { client_id: client.id, month, year, confirmed: confirmed.length, not_confirmed };
}
