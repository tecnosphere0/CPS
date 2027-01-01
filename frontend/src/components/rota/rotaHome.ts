import type { AppNotification } from "../../hooks/useNotifications";

/** Today in the UK as YYYY-MM-DD, wherever the browser is. */
export const ukToday = (now: Date = new Date()): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);

/** A moment (not a calendar date) in UK time; empty when it is missing or not a date. */
export const ukDateTime = (iso?: string | null): string => {
  const moment = new Date(iso || "");
  if (Number.isNaN(moment.getTime())) return "";
  return moment.toLocaleString("en-GB", {
    timeZone: "Europe/London", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit",
  });
};

export const plural = (count: number, one: string, many: string = `${one}s`): string => `${count} ${count === 1 ? one : many}`;

/* ── Notifications ────────────────────────────────────────── */

export const SHIFT_ALERT_TYPES = ["shift_booked", "shift_changed", "shift_cancelled"];

const NOTIFICATION_LABELS: Record<string, string> = {
  hubspot_sync_failure:       "HubSpot sync failure",
  rota_gap:                   "Rota gap",
  cover_unfilled:             "Cover unfilled",
  cover_email_not_set_up:     "Cover emails not set up",
  leave_cover_stands:         "Leave withdrawn, cover still booked",
  restricted_booking_attempt: "Restricted booking attempt",
  rota_not_confirmed:         "Rota not confirmed",
  rota_not_sent:              "Rota not sent",
  rota_sent:                  "Rota sent",
  shift_booked:               "New shift",
  shift_changed:              "Shift changed",
  shift_cancelled:            "Shift cancelled",
};

/** A type without a label is written out: "absence_alert" becomes "Absence alert". */
export const notificationLabel = (type?: string): string => {
  if (!type) return "Notification";
  const words = type.replace(/_/g, " ");
  return NOTIFICATION_LABELS[type] || words.charAt(0).toUpperCase() + words.slice(1);
};

/** The unread shift alerts, newest first. */
export const shiftAlerts = (notifications: AppNotification[] = []): AppNotification[] => {
  const time = (n: AppNotification) => new Date(n.createdAt || 0).getTime();
  return notifications.filter((n) => !n.read && SHIFT_ALERT_TYPES.includes(n.type)).sort((a, b) => time(b) - time(a));
};

/* ── A clinician's own shifts ─────────────────────────────── */

interface ShiftLike { status?: string; shift_type?: string; booking_status?: string; start_time?: string | null; end_time?: string | null }

export const shiftStatus = (shift: ShiftLike): string => String(shift.status || shift.shift_type || "").toLowerCase();

/** Only work is booked provisionally; leave and cancelled shifts carry the same field without a meaning. */
export const isProvisional = (shift: ShiftLike): boolean =>
  shift.booking_status === "provisional" && ["working", "cover"].includes(shiftStatus(shift));

export const shiftTimes = (shift: ShiftLike): string =>
  shift.start_time && shift.end_time ? `${shift.start_time.slice(0, 5)} to ${shift.end_time.slice(0, 5)}` : "All day";
