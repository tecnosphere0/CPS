import React from "react";
import { AlertTriangle, BookOpen, Briefcase, LucideIcon, Thermometer, Umbrella, UserPlus, XCircle } from "lucide-react";
import { CalendarShift, STATUS_LABELS, bookingLabel, statusLabel, statusWords } from "./rotaCalendar";
import { formatDate, formatTimes } from "./rotaDates";
import { FOCUS_RING } from "./rotaStates";

interface StatusStyle { chip: string; dot: string; Icon: LucideIcon }

const STYLES: Record<string, StatusStyle> = {
  working:       { chip: "bg-emerald-100 text-emerald-900 border-emerald-400", dot: "bg-emerald-600", Icon: Briefcase },
  annual_leave:  { chip: "bg-blue-100 text-blue-900 border-blue-400",          dot: "bg-blue-600",    Icon: Umbrella },
  sick:          { chip: "bg-red-100 text-red-900 border-red-400",             dot: "bg-red-600",     Icon: Thermometer },
  cppe_training: { chip: "bg-purple-100 text-purple-900 border-purple-400",    dot: "bg-purple-600",  Icon: BookOpen },
  cover:         { chip: "bg-amber-100 text-amber-900 border-amber-500",       dot: "bg-amber-500",   Icon: UserPlus },
  cancelled:     { chip: "bg-slate-100 text-slate-700 border-slate-400",       dot: "bg-slate-500",   Icon: XCircle },
};
const OTHER: StatusStyle = { chip: "bg-white text-slate-800 border-slate-400", dot: "bg-slate-800", Icon: AlertTriangle };

export const statusStyle = (status: string): StatusStyle => STYLES[status] ?? OTHER;

/** A dashed border is a provisional booking, in the calendar as in the legend. */
const border = (shift: Pick<CalendarShift, "status" | "booking_status">) =>
  bookingLabel(shift) === "Provisional" ? "border-2 border-dashed" : "border";

export const StatusBadge = ({ shift }: { shift: Pick<CalendarShift, "status" | "booking_status"> }) => {
  const { chip, Icon } = statusStyle(shift.status);
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-semibold ${chip} ${border(shift)}`}>
      <Icon size={13} aria-hidden="true" /> {statusWords(shift)}
    </span>
  );
};

/** One shift in a calendar cell: a title, perhaps a second line, and the status in words under it. */
export const ShiftButton = ({ shift, title, detail, onClick }: { shift: CalendarShift; title: string; detail?: string | null; onClick: () => void }) => {
  const { chip, Icon } = statusStyle(shift.status);
  const description = [
    shift.clinician_name || "Clinician", statusWords(shift), shift.practice_name, formatTimes(shift.start_time, shift.end_time), formatDate(shift.date),
  ].filter(Boolean).join(", ");
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={description}
      title={description}
      className={`block min-h-10 w-full rounded-lg px-1.5 py-1 text-left text-[11px] leading-snug transition-shadow hover:shadow-md ${chip} ${border(shift)} ${FOCUS_RING}`}
    >
      <span className="block truncate font-bold">{title}</span>
      {detail && <span className="block truncate">{detail}</span>}
      <span className="flex items-center gap-1">
        <Icon size={11} aria-hidden="true" className="shrink-0" />
        <span className="truncate">{statusLabel(shift.status)}</span>
      </span>
      {bookingLabel(shift) === "Provisional" && <span className="block truncate">Provisional</span>}
    </button>
  );
};

export const StatusLegend = () => (
  <ul aria-label="Colours of the rota" className="flex flex-wrap gap-2">
    {Object.keys(STATUS_LABELS).map((status) => {
      const { chip, Icon } = statusStyle(status);
      return (
        <li key={status} className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-xs font-semibold ${chip}`}>
          <Icon size={12} aria-hidden="true" /> {statusLabel(status)}
        </li>
      );
    })}
    <li className="inline-flex items-center rounded-lg border-2 border-dashed border-slate-500 bg-white px-2 py-1 text-xs font-semibold text-slate-700">
      Dashed border: provisional booking
    </li>
  </ul>
);
