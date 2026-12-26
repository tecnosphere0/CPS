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

/** §10 pt5 — the service codes of a cover booking. */
export const SERVICE_CODES = ["PCN", "GP", "EA"] as const;

/** §10 pt4 — why a slot is unfilled. */
export const GAP_REASONS = ["approved_leave", "sick", "vacancy"] as const;
export type GapReason = (typeof GAP_REASONS)[number];

/**
 * ASSUMPTION (§10 pt6 is still open): the cover-request statuses and experience options are not
 * agreed. These are the statuses the code already used; there is no CHECK in the database, so the
 * list can change here without a migration.
 */
export const COVER_REQUEST_STATUSES = ["open", "assigned", "filled", "cancelled"] as const;

/** ASSUMPTION (§10 pt6): the experience a cover request can ask for, from the systems and workstreams of the clinician profile. */
export const EXPERIENCE_OPTIONS = [
  "EMIS", "SystmOne", "SMR", "EHCH", "Enhanced Access", "QOF Reviews", "Care Homes", "Long-Term Conditions",
  "Frailty", "Medicines Reconciliation", "Anticoagulation",
] as const;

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

/**
 * §10 pt12 — who may do what on the rota API. compliance_training has no access at all, and a clinician
 * only reaches their own rota. An ops manager may only change their own clients' rota: lib/rotaAccess.
 * ASSUMPTION: pt12 does not say who may send, so that stays with the roles that could: super_admin and ops_manager.
 */
export const ROTA_ROLES = {
  view: ["super_admin", "ops_manager", "workforce", "director", "finance"],
  generate: ["super_admin", "ops_manager"],
  edit: ["super_admin", "ops_manager", "workforce"],
  confirm: ["super_admin", "ops_manager", "workforce"],
  send: ["super_admin", "ops_manager"],
  /** Of a shift that is not in the past; past ones only by super_admin (pt20). */
  remove: ["super_admin", "ops_manager"],
  /** pt14 — it shows names with leave and sickness. */
  dailyBreakdown: ["super_admin", "ops_manager", "workforce", "director"],
  /** ROT 08 to ROT 10 — the gap and cover screens. */
  gaps: ["super_admin", "ops_manager", "workforce", "director"],
  /** The send day (pt13), until Module 14 owns the settings. */
  settings: ["super_admin"],
};
