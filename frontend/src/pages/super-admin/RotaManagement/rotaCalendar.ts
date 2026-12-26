/** The shifts of the monthly and weekly rota: filtering, grouping and counting. */
import { ukToday } from "./rotaDates";

export interface CalendarShift {
  id: string;
  date: string;
  status: string;
  booking_status?: string | null;
  start_time?: string | null;
  end_time?: string | null;
  hours?: number | null;
  clinician_id: string;
  clinician_name?: string | null;
  practice_id: string;
  practice_name?: string | null;
  client_id?: string | null;
  client_name?: string | null;
  responsible_ops_manager?: string | null;
  responsible_ops_manager_name?: string | null;
  clinical_system?: string | null;
  service_code?: string | null;
  workstreams_notes?: string | null;
}

export const STATUS_LABELS: Record<string, string> = {
  working: "Working",
  annual_leave: "Annual leave",
  sick: "Sick",
  cppe_training: "CPPE training",
  cover: "Cover",
  cancelled: "Cancelled",
};

export const statusLabel = (status: string): string => (status === "gap" ? "Gap" : STATUS_LABELS[status] ?? status);

/** Only work is booked: leave, a gap and a cancelled shift are neither provisional nor confirmed. */
export const isBooking = (status: string): boolean => status === "working" || status === "cover";

export const bookingLabel = (shift: Pick<CalendarShift, "status" | "booking_status">): "Provisional" | "Confirmed" | null =>
  !isBooking(shift.status) ? null : shift.booking_status === "confirmed" ? "Confirmed" : "Provisional";

export const statusWords = (shift: Pick<CalendarShift, "status" | "booking_status">): string =>
  [statusLabel(shift.status), bookingLabel(shift)?.toLowerCase()].filter(Boolean).join(", ");

/* ── Filters ─────────────────────────────────────────────────────────── */

export interface ShiftFilters { client: string; opsManager: string; clinician: string; status: string }

export const NO_FILTERS: ShiftFilters = { client: "", opsManager: "", clinician: "", status: "" };
export const UNASSIGNED = "unassigned";

export const hasFilters = (filters: ShiftFilters): boolean => Object.values(filters).some(Boolean);

const hasStatus = (shift: CalendarShift, status: string): boolean =>
  status === "provisional" || status === "confirmed" ? bookingLabel(shift)?.toLowerCase() === status : shift.status === status;

/** The shifts that match every filter that is set. */
export const filterShifts = (shifts: CalendarShift[], { client, opsManager, clinician, status }: ShiftFilters): CalendarShift[] =>
  shifts.filter((s) =>
    (!client || s.client_id === client) &&
    (!opsManager || (s.responsible_ops_manager ?? UNASSIGNED) === opsManager) &&
    (!clinician || s.clinician_id === clinician) &&
    (!status || hasStatus(s, status)));

export interface Option { value: string; label: string }

/** Every value once, by name; "Unassigned" comes last. */
export function filterOptions(shifts: CalendarShift[]): { clients: Option[]; opsManagers: Option[]; clinicians: Option[] } {
  const clients = new Map<string, string>();
  const opsManagers = new Map<string, string>();
  const clinicians = new Map<string, string>();
  for (const s of shifts) {
    if (s.client_id) clients.set(s.client_id, s.client_name || "Client without a name");
    opsManagers.set(s.responsible_ops_manager ?? UNASSIGNED, s.responsible_ops_manager ? s.responsible_ops_manager_name || "Ops manager without a name" : "Unassigned");
    clinicians.set(s.clinician_id, s.clinician_name || "Clinician");
  }
  const sorted = (options: Map<string, string>): Option[] =>
    [...options].map(([value, label]) => ({ value, label })).sort((a, b) =>
      Number(a.value === UNASSIGNED) - Number(b.value === UNASSIGNED) || a.label.localeCompare(b.label));
  return { clients: sorted(clients), opsManagers: sorted(opsManagers), clinicians: sorted(clinicians) };
}

/* ── Grouping ────────────────────────────────────────────────────────── */

/** The shifts on these days out of one or two loaded months, each shift once. */
export function shiftsOnDays(months: CalendarShift[][], days: string[]): CalendarShift[] {
  const wanted = new Set(days);
  const byId = new Map(months.flat().filter((s) => wanted.has(s.date)).map((s) => [s.id, s]));
  return [...byId.values()];
}

export function groupByDay(shifts: CalendarShift[]): Record<string, CalendarShift[]> {
  const days: Record<string, CalendarShift[]> = {};
  for (const shift of shifts) (days[shift.date] ??= []).push(shift);
  return days;
}

export interface ClinicianWeek { id: string; name: string; days: Record<string, CalendarShift[]>; worked: number }

/** One row for each clinician with a shift, by name. `worked` leaves out leave and cancelled shifts. */
export function groupByClinician(shifts: CalendarShift[]): ClinicianWeek[] {
  const rows = new Map<string, ClinicianWeek>();
  for (const shift of shifts) {
    if (!rows.has(shift.clinician_id)) rows.set(shift.clinician_id, { id: shift.clinician_id, name: shift.clinician_name || "Clinician", days: {}, worked: 0 });
    const row = rows.get(shift.clinician_id)!;
    (row.days[shift.date] ??= []).push(shift);
    if (isBooking(shift.status)) row.worked += 1;
  }
  return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/* ── What the clinician is told ──────────────────────────────────────── */

type BookedShift = { date: string; status: string; clinician_id?: string | null };

/** Somebody is booked on it and it is still to come: they get an email when it is taken away from them. */
export const isUpcomingBooking = (shift: BookedShift, today: string = ukToday()): boolean =>
  !!shift.clinician_id && isBooking(shift.status) && shift.date.slice(0, 10) >= today;

/** Whether this edit takes the clinician off the shift, which sends them the email of a cancelled shift. */
export const takesClinicianOff = (shift: BookedShift, next: { status: string; clinician_id?: string | null }, today?: string): boolean =>
  isUpcomingBooking(shift, today) && (["gap", "cancelled"].includes(next.status) || (next.clinician_id ?? "") !== shift.clinician_id);

/* ── Who may change a shift ──────────────────────────────────────────── */

/** An ops manager only changes the rota of their own clients. Without a known ops manager the server decides. */
export const isOwnClient = (role: string | undefined, userId: string, shift: CalendarShift): boolean =>
  role !== "ops_manager" || shift.responsible_ops_manager === undefined || shift.responsible_ops_manager === userId;
