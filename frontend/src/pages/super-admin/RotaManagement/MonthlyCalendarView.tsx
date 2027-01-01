import React, { useMemo, useState } from "react";
import { useAuth } from "../../../context/AuthContext";
import { canEditRota, canViewGaps } from "../../../config/rotaRoleVisibility";
import { useGapTracker } from "../../../hooks/useRota";
import { Dialog, DialogCloseButton, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../../../components/ui/dialog";
import CoverBookingModal, { CoverTarget } from "./CoverBookingModal";
import EditShiftModal from "./EditShiftModal";
import ShiftDetailModal from "./ShiftDetailModal";
import { targetOfGap } from "./coverHelpers";
import { CalendarShift, ShiftFilters, filterShifts, groupByDay, hasFilters } from "./rotaCalendar";
import { useRotaCalendar } from "./rotaCalendarQuery";
import { formatDate, formatMonth, formatTimes, monthOf, monthWeeks, ukToday } from "./rotaDates";
import { plural } from "./rotaMessages";
import { FOCUS_RING, RotaEmpty, RotaError, RotaLoading, useReturnFocus } from "./rotaStates";
import { ShiftButton, StatusBadge, StatusLegend, statusStyle } from "./rotaStatusStyles";

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const SHOWN_PER_DAY = 3;

interface DayCellProps {
  day: string;
  shifts: CalendarShift[];
  onOpenDay: () => void;
  onOpenShift: (shift: CalendarShift) => void;
}

function DayCell({ day, shifts, onOpenDay, onOpenShift }: DayCellProps) {
  const isToday = day === ukToday();
  const count = plural(shifts.length, "shift");
  const label = `${formatDate(day)}: all ${count}`;
  return (
    <td aria-current={isToday ? "date" : undefined} className={`h-20 border border-slate-200 p-1 align-top lg:h-32 ${isToday ? "bg-blue-50" : "bg-white"}`}>
      <span className={`mb-1 inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-xs font-bold ${isToday ? "bg-blue-700 text-white" : "text-slate-700"}`}>
        {Number(day.slice(8))}
      </span>
      {shifts.length > 0 && (
        <>
          <button type="button" onClick={onOpenDay} aria-label={label} className={`block min-h-11 w-full rounded-lg border border-slate-200 bg-slate-50 px-0.5 py-1 text-center text-slate-800 hover:bg-slate-100 lg:hidden ${FOCUS_RING}`}>
            <span className="block text-sm font-bold leading-tight">{shifts.length}</span>
            <span aria-hidden="true" className="mt-1 flex flex-wrap justify-center gap-0.5">
              {[...new Set(shifts.map((s) => s.status))].map((status) => <span key={status} className={`h-1.5 w-1.5 rounded-full ${statusStyle(status).dot}`} />)}
            </span>
          </button>
          <div className="hidden space-y-1 lg:block">
            {shifts.slice(0, SHOWN_PER_DAY).map((shift) => (
              <ShiftButton key={shift.id} shift={shift} title={shift.clinician_name || "Clinician"} onClick={() => onOpenShift(shift)} />
            ))}
            {shifts.length > SHOWN_PER_DAY && (
              <button type="button" onClick={onOpenDay} aria-label={label} className={`min-h-10 w-full rounded-lg text-xs font-bold text-blue-700 hover:bg-blue-50 ${FOCUS_RING}`}>
                All {count}
              </button>
            )}
          </div>
        </>
      )}
    </td>
  );
}

function DayDialog({ day, shifts, onClose, onOpenShift }: { day: string; shifts: CalendarShift[]; onClose: () => void; onOpenShift: (shift: CalendarShift) => void }) {
  const returnFocus = useReturnFocus();
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="gap-0 bg-white" {...returnFocus}>
        <DialogHeader className="pr-12">
          <DialogTitle className="leading-snug">{formatDate(day)}</DialogTitle>
          <DialogDescription className="text-slate-600">{plural(shifts.length, "shift")}. Choose one to see the details.</DialogDescription>
        </DialogHeader>
        <DialogCloseButton className="p-3 opacity-100" />
        <ul className="divide-y divide-slate-200">
          {shifts.map((shift) => (
            <li key={shift.id}>
              <button type="button" onClick={() => onOpenShift(shift)} className={`flex min-h-14 w-full flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-2 text-left hover:bg-slate-50 sm:px-6 ${FOCUS_RING} focus-visible:ring-inset`}>
                <span className="min-w-0">
                  <span className="block text-sm font-bold text-slate-900">{shift.clinician_name || "Clinician"}</span>
                  <span className="block text-sm text-slate-600">{[shift.practice_name, formatTimes(shift.start_time, shift.end_time)].filter(Boolean).join(", ")}</span>
                </span>
                <StatusBadge shift={shift} />
              </button>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}

export interface MonthlyCalendarViewProps {
  /** Any day of the month that is shown. */
  date: string;
  filters: ShiftFilters;
}

export default function MonthlyCalendarView({ date, filters }: MonthlyCalendarViewProps) {
  const role = useAuth().user?.role;
  const { shifts, isLoading, error, refetch } = useRotaCalendar("monthly", date);
  const byDay = useMemo(() => groupByDay(filterShifts(shifts, filters)), [shifts, filters]);
  // Who is off has a shift that is a gap until somebody covers it: then the detail offers to book cover.
  const { data: tracker } = useGapTracker({ window: "6m" }, { enabled: canEditRota(role) && canViewGaps(role) });

  const [openDay, setOpenDay] = useState<string | null>(null);
  const [openShift, setOpenShift] = useState<CalendarShift | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [coverGap, setCoverGap] = useState<CoverTarget | null>(null);

  const { month, year } = monthOf(date);
  const gap = openShift && tracker?.gaps.find((g) => g.shift_id === openShift.id && g.can_edit);
  const dayShifts = openDay ? byDay[openDay] : undefined;

  if (isLoading) return <RotaLoading text="Loading the rota…" />;
  if (error) return <RotaError error={error} onRetry={refetch} />;
  if (!shifts.length) return <RotaEmpty title={`There are no shifts in ${formatMonth(month, year)}`}>The rota of this month has not been generated yet, or it has no shifts.</RotaEmpty>;

  return (
    <section aria-labelledby="monthly-title" className="space-y-3">
      <h2 id="monthly-title" className="text-lg font-bold text-slate-800">{formatMonth(month, year)}</h2>
      <StatusLegend />
      {hasFilters(filters) && Object.keys(byDay).length === 0 && <RotaEmpty title="No shifts match the filters" />}

      <table className="w-full table-fixed border-collapse">
        <caption className="sr-only">Rota of {formatMonth(month, year)}: the shifts of each day</caption>
        <thead>
          <tr>
            {WEEKDAYS.map((name) => (
              <th key={name} scope="col" abbr={name} className="border border-slate-200 bg-slate-100 py-2 text-center text-xs font-bold text-slate-700">{name.slice(0, 3)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {monthWeeks(date).map((week) => (
            <tr key={week[0]}>
              {week.map((day) => monthOf(day).month === month
                ? <DayCell key={day} day={day} shifts={byDay[day] ?? []} onOpenDay={() => setOpenDay(day)} onOpenShift={setOpenShift} />
                : <td key={day} className="border border-slate-200 bg-slate-100" />)}
            </tr>
          ))}
        </tbody>
      </table>

      {openDay && dayShifts && <DayDialog day={openDay} shifts={dayShifts} onClose={() => setOpenDay(null)} onOpenShift={setOpenShift} />}
      {openShift && (
        <ShiftDetailModal
          key={openShift.id}
          shift={openShift}
          onClose={() => setOpenShift(null)}
          onBookCover={gap ? () => { setOpenShift(null); setOpenDay(null); setCoverGap(targetOfGap(gap)); } : undefined}
          onEdit={() => { setOpenShift(null); setOpenDay(null); setEditing(openShift.id); }}
        />
      )}
      {editing && <EditShiftModal shiftId={editing} onClose={() => setEditing(null)} />}
      {coverGap && <CoverBookingModal open gap={coverGap} onClose={() => setCoverGap(null)} />}
    </section>
  );
}
