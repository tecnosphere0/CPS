/**
 * config/rotaRoleVisibility.ts — frontend mirror of the Module 05 rota RBAC (§10 pt12).
 *
 * The API enforces access (backend config/rotaConfig ROTA_ROLES); this hides the screens and controls a
 * role cannot use. An ops manager may only change their own clients' rota: the server decides that.
 *
 *   super_admin         → everything, and the only role that deletes past shifts.
 *   ops_manager         → views all; generates, edits, sends their own clients' rota.
 *   workforce           → views all; edits shifts, fills cover.
 *   director / finance  → read only.
 *   compliance_training → no access. clinician → own rota, in the clinician portal.
 */
const norm = (role?: string): string => {
  const r = String(role || "").toLowerCase().trim();
  return r === "workforce_manager" ? "workforce" : r;
};

/** For the route guard, which compares role names as they are. */
export const ROTA_VIEW_ROLES = ["super_admin", "ops_manager", "workforce", "workforce_manager", "director", "finance"];

/** Create and edit shifts, and book cover. */
export const canEditRota = (role?: string): boolean => ["super_admin", "ops_manager", "workforce"].includes(norm(role));

export const canGenerateRota = (role?: string): boolean => ["super_admin", "ops_manager"].includes(norm(role));

export const canSendRota = canGenerateRota;

/** `date` and `today` are YYYY-MM-DD; today is the UK date, as on the server. */
export const canDeleteShift = (role: string | undefined, date: string, today: string = londonToday()): boolean =>
  norm(role) === "super_admin" || (norm(role) === "ops_manager" && String(date).slice(0, 10) >= today);

const londonToday = (): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
