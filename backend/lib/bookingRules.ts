/**
 * Module 05 — the rules for booking a clinician (ROT 05, ROT 06, ROT 15). Every way to book one goes through
 * here: creating, editing and generating shifts, and cover. No role can override any of them.
 */
import { Request } from "express";
import { inTransaction, query } from "../config/db.js";
import { SQL_PRACTICE_JOINS, SQL_PRACTICE_NAME } from "./sqlJoins.js";
import { approvedLeave } from "./approvedLeave.js";
import { BlockedSlot, logBlockedBooking } from "./blockedBooking.js";
import { preStartComplete } from "./clinicianCompliance.js";
import { idsOfClinician, restrictionAtPractice } from "./clinicianRestriction.js";
import { toDateOnly } from "./dateOnly.js";
import { LEAVE_STATUSES } from "../config/rotaConfig.js";

/** A shift with one of these statuses books its clinician; leave, a gap and a cancelled shift do not. */
export const isBooking = (status: string): boolean => ["working", "cover"].includes(status);

export interface Refusal { status: number; message: string; data: any }

export interface Slot extends BlockedSlot {
  clinician_id: string;
  practice_id: string;
  date: string;
  start_time?: string | null;
  end_time?: string | null;
}

const slotOf = ({ clinician_id, practice_id, date, shift_id, gap_id }: Slot): BlockedSlot => ({ clinician_id, practice_id, date, shift_id, gap_id });

/** ROT 05 — the hard block. The refusal is logged and raises the alert; null when the clinician is not restricted. */
export async function refuseRestricted(req: Request, slot: Slot): Promise<Refusal | null> {
  const { blocked, reason, level } = await restrictionAtPractice(slot.clinician_id, slot.practice_id);
  if (!blocked) return null;
  await logBlockedBooking(req, "RESTRICTED", reason, slotOf(slot));
  return { status: 403, message: `This clinician cannot be booked here. ${reason}`, data: { reason, level } };
}

/** What is wrong with a pre-start checklist that is not complete. */
export const preStartProblem = ({ required, missing }: { required: string[]; missing: string[] }): string => required.length
  ? `Missing pre-start documents: ${missing.join(", ")}`
  : "The compliance catalogue marks no document as required before the start for this clinician, so the pre-start checklist cannot be checked";

/** ROT 06 — a booking is only confirmed with a complete pre-start checklist. It can be saved as provisional. */
export async function refuseConfirming(req: Request, slot: Slot): Promise<Refusal | null> {
  const checklist = await preStartComplete(slot.clinician_id);
  if (checklist.complete) return null;
  const problem = preStartProblem(checklist), { missing } = checklist;
  await logBlockedBooking(req, "COMPLIANCE", problem, { ...slotOf(slot), missing });
  return { status: 409, message: `This booking cannot be confirmed. ${problem}`, data: { missing } };
}

/** What the reply to a saved booking says: provisional, and why it could not be confirmed yet. */
export async function savedMessage(saved: string, shift: { clinician_id?: string | null; status: string; booking_status: string }) {
  if (!shift.clinician_id || !isBooking(shift.status) || shift.booking_status === "confirmed") return saved;
  const checklist = await preStartComplete(shift.clinician_id);
  return checklist.complete ? saved : `${saved} as provisional. ${preStartProblem(checklist)}`;
}

const minutes = (t: string | null | undefined, otherwise: string) => String(t || otherwise).slice(0, 5);

/** Two shifts on one day overlap. One without times is taken to last the whole day. */
export const overlaps = (
  a: { start_time?: string | null; end_time?: string | null }, b: { start_time?: string | null; end_time?: string | null }
): boolean => {
  if (!a.start_time || !a.end_time || !b.start_time || !b.end_time) return true;
  return minutes(a.start_time, "") < minutes(b.end_time, "") && minutes(b.start_time, "") < minutes(a.end_time, "");
};

/** Until the transaction ends, nobody else books these clinicians (or covers this gap). Always in the same order, so two calls never wait for each other. */
export async function lockBookings(ids: string[]): Promise<void> {
  await query(
    `SELECT pg_advisory_xact_lock(k) FROM (SELECT DISTINCT hashtext('booking:' || id) AS k FROM unnest($1::text[]) id ORDER BY k) keys`,
    [ids]
  );
}

const LEAVE_NAMES: Record<string, string> = { annual: "annual leave", sick: "sick leave", cppe: "CPPE training" };

class DoubleBooking extends Error {
  statusCode = 409;
  constructor(message: string, readonly slot: Slot) { super(message); }
}

/**
 * ROT 15 — runs `save` in a transaction when the clinician is free in all these slots, which are of one
 * clinician. An overlap with another shift, at any practice, or approved leave on that day, also when there is no
 * shift for it, is logged and thrown as an error for the user (409).
 */
export async function saveWhenFree<T>(req: Request, slots: Slot[], save: () => Promise<T>): Promise<T> {
  try {
    return await inTransaction(async () => {
      const ids = await idsOfClinician(slots[0].clinician_id);
      await lockBookings(ids);
      const { rows } = await query(
        `SELECT s.id, s.date, s.start_time, s.end_time, s.status, ${SQL_PRACTICE_NAME} AS practice_name
           FROM shifts s ${SQL_PRACTICE_JOINS("s.practice_id")}
          WHERE s.clinician_id = ANY($1) AND s.date = ANY($2::date[]) AND s.status NOT IN ('cancelled', 'gap')
          ORDER BY s.date, s.start_time`,
        [ids, slots.map((s) => s.date)]
      );
      const dates = slots.map((s) => s.date).sort();
      const leave = (await approvedLeave(dates[0], dates[dates.length - 1])).filter((l) => ids.includes(l.clinician_id));
      for (const slot of slots) {
        // Somebody who takes back the leave on its own shift knows about it.
        const takesBack = rows.some((r: any) => r.id === slot.shift_id && (LEAVE_STATUSES as readonly string[]).includes(r.status));
        const away = !takesBack && leave.find((l) => l.from <= slot.date && slot.date <= l.to);
        if (away) throw new DoubleBooking(`This clinician has approved ${LEAVE_NAMES[away.leave_type] || "leave"} on ${slot.date}`, slot);
        const other = rows.find((r: any) => r.id !== slot.shift_id && toDateOnly(r.date) === slot.date && overlaps(r, slot));
        if (!other) continue;
        const what = isBooking(other.status) ? "works" : `has ${other.status.replace("_", " ")}`;
        const times = other.start_time && other.end_time ? ` from ${minutes(other.start_time, "")} to ${minutes(other.end_time, "")}` : "";
        throw new DoubleBooking(
          `Double booking: this clinician already ${what} on ${slot.date}${times}${other.practice_name ? ` at ${other.practice_name}` : ""}`, slot
        );
      }
      return save();
    });
  } catch (err: any) {
    if (err instanceof DoubleBooking) await logBlockedBooking(req, "DOUBLE_BOOKING", err.message, slotOf(err.slot));
    throw err;
  }
}
