/**
 * Module 05 (Rota & Bookings) constants. The same lists are CHECK constraints in the migration
 * 20261224000000_module05_rota_data_model, except the cover-request ones, which are still open.
 */
import { daysBetween, londonToday } from "../lib/dateOnly.js";

/** §10 pt2 / spec §6.2 — the statuses of the one shift table. */
export const SHIFT_STATUSES = ["working", "annual_leave", "sick", "cppe_training", "gap", "cover", "cancelled"] as const;

/** Statuses that are time off, not work. */
export const LEAVE_STATUSES = ["annual_leave", "sick", "cppe_training"] as const;

export const BOOKING_STATUSES = ["provisional", "confirmed"] as const;

/** §10 pt4 — why a slot is unfilled. */
export const GAP_REASONS = ["approved_leave", "sick", "vacancy"] as const;
export type GapReason = (typeof GAP_REASONS)[number];

/**
 * ASSUMPTION (§10 pt6 is still open): the cover-request statuses and experience options are not
 * agreed. These are the statuses the code already used; there is no CHECK in the database, so the
 * list can change here without a migration.
 */
export const COVER_REQUEST_STATUSES = ["open", "assigned", "filled", "cancelled"] as const;

/** "cppe" is what the screens send and what `shifts` used to store; the one name is cppe_training. */
export const normaliseShiftStatus = (status: any, fallback = "working"): string => {
  const s = String(status || fallback).trim().toLowerCase();
  return s === "cppe" ? "cppe_training" : s;
};

export const isShiftStatus = (status: string): boolean => (SHIFT_STATUSES as readonly string[]).includes(status);

export type UrgencyBand = "red" | "amber" | "yellow" | "grey";

/** §10 pt6 — red up to 14 days ahead, amber 15 to 28, yellow 29 to 60, grey beyond. */
export const gapUrgencyBand = (date: string, today: string = londonToday()): UrgencyBand => {
  const days = daysBetween(today, date);
  if (days <= 14) return "red";
  if (days <= 28) return "amber";
  if (days <= 60) return "yellow";
  return "grey";
};
