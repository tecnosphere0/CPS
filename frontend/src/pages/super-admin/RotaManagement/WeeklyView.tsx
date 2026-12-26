import React, { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { useAuth } from "../../../context/AuthContext";
import { canEditRota } from "../../../config/rotaRoleVisibility";
import { Button } from "../../../components/ui/Button";
import AddShiftModal from "./AddShiftModal";
import EditShiftModal from "./EditShiftModal";
import ShiftDetailModal from "./ShiftDetailModal";
import { CalendarShift, ClinicianWeek, ShiftFilters, bookingLabel, filterShifts, groupByClinician, hasFilters, isBooking } from "./rotaCalendar";
import { useRotaCalendar } from "./rotaCalendarQuery";
import { addDays, formatDate, formatTimes, ukToday } from "./rotaDates";
import { FOCUS_RING, RotaEmpty, RotaError, RotaLoading } from "./rotaStates";
import { ShiftButton, StatusLegend } from "./rotaStatusStyles";

const Figure = ({ label, value }: { label: string; value: number }) => (
  <div className="rounded-xl border border-slate-200 bg-white px-4 py-3">
    <dt className="text-xs font-bold text-slate-600">{label}</dt>
    <dd className="text-2xl font-extrabold text-slate-900">{value}</dd>
  </div>
);

export interface WeeklyViewProps {
  /** Any day of the week that is shown. */
  date: string;
  onDateChange: (date: string) => void;
  filters: ShiftFilters;
}

export default function WeeklyView({ date, onDateChange, filters }: WeeklyViewProps) {
  const canEdit = canEditRota(useAuth().user?.role);
  const { days, shifts, isLoading, error, refetch } = useRotaCalendar("weekly", date);
  const shown = useMemo(() => filterShifts(shifts, filters), [shifts, filters]);
  const rows = useMemo(() => groupByClinician(shown), [shown]);

  const [openShift, setOpenShift] = useState<CalendarShift | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState<{ clinicianId?: string; date?: string } | null>(null);

  // With a filter an empty cell can hide another shift, so nothing is added from it.
  const canAddInCell = canEdit && !hasFilters(filters);
  const today = ukToday();
  const booked = shown.filter((s) => isBooking(s.status));

  const cell = (row: ClinicianWeek, day: string) => (
    <div className="space-y-1">
      {(row.days[day] ?? []).map((shift) => <ShiftButton key={shift.id} shift={shift} title={formatTimes(shift.start_time, shift.end_time)} detail={shift.practice_name} onClick={() => setOpenShift(shift)} />)}
      {canAddInCell && !row.days[day] && (
        <button
          type="button"
          onClick={() => setAdding({ clinicianId: row.id, date: day })}
          aria-label={`Add a shift for ${row.name} on ${formatDate(day)}`}
          className={`flex h-10 w-full items-center justify-center rounded-lg border border-dashed border-slate-300 text-slate-500 hover:border-blue-600 hover:bg-blue-50 hover:text-blue-700 ${FOCUS_RING}`}
        >
          <Plus size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  );

  return (
    <section aria-labelledby="weekly-title" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="weekly-title" aria-live="polite" className="text-lg font-bold text-slate-800">
          {formatDate(days[0], { day: "numeric", month: "long" })} to {formatDate(days[6], { day: "numeric", month: "long", year: "numeric" })}
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" className="h-10 w-11 !px-0" aria-label="Previous week" onClick={() => onDateChange(addDays(date, -7))}><ChevronLeft size={16} aria-hidden="true" /></Button>
          <Button variant="outline" className="h-10" onClick={() => onDateChange(today)}>This week</Button>
          <Button variant="outline" className="h-10 w-11 !px-0" aria-label="Next week" onClick={() => onDateChange(addDays(date, 7))}><ChevronRight size={16} aria-hidden="true" /></Button>
          {canEdit && <Button className="h-10" onClick={() => setAdding({})}><Plus size={14} aria-hidden="true" /> Add shift</Button>}
        </div>
      </div>
      <StatusLegend />

      {isLoading ? <RotaLoading text="Loading the week…" />
        : error ? <RotaError error={error} onRetry={refetch} />
        : rows.length === 0 ? <RotaEmpty title={hasFilters(filters) ? "No shifts match the filters in this week" : "There are no shifts in this week"} />
        : (
          <>
            <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Figure label="Clinicians" value={rows.length} />
              <Figure label="Working and cover" value={booked.length} />
              <Figure label="Of which provisional" value={booked.filter((s) => bookingLabel(s) === "Provisional").length} />
              <Figure label="Leave, sick and CPPE" value={shown.filter((s) => ["annual_leave", "sick", "cppe_training"].includes(s.status)).length} />
            </dl>

            <ul className="space-y-3 lg:hidden">
              {rows.map((row) => (
                <li key={row.id} className="rounded-2xl border border-slate-200 bg-white p-4">
                  <h3 className="mb-2 text-sm font-bold text-slate-900">{row.name}</h3>
                  <dl className="space-y-2">
                    {days.filter((day) => row.days[day] || canAddInCell).map((day) => (
                      <div key={day} className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-2">
                        <dt className={`text-xs font-bold ${day === today ? "text-blue-700" : "text-slate-600"}`}>
                          {formatDate(day, { weekday: "short", day: "numeric" })}{day === today && " (today)"}
                        </dt>
                        <dd>{cell(row, day)}</dd>
                      </div>
                    ))}
                  </dl>
                </li>
              ))}
            </ul>

            <div className="hidden overflow-x-auto rounded-2xl border border-slate-200 bg-white lg:block">
              <table className="w-full min-w-[56rem] table-fixed border-collapse text-xs">
                <caption className="sr-only">Shifts of each clinician from {formatDate(days[0])} to {formatDate(days[6])}</caption>
                <thead>
                  <tr className="bg-slate-100 text-slate-700">
                    <th scope="col" className="sticky left-0 z-10 w-40 bg-slate-100 px-3 py-3 text-left font-bold">Clinician</th>
                    {days.map((day) => (
                      <th key={day} scope="col" aria-current={day === today ? "date" : undefined} className={`px-1 py-3 text-center font-bold ${day === today ? "bg-blue-700 text-white" : ""}`}>
                        {formatDate(day, { weekday: "short", day: "numeric" })}
                      </th>
                    ))}
                    <th scope="col" className="w-20 px-2 py-3 text-center font-bold">Shifts worked</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.id} className="border-t border-slate-200">
                      <th scope="row" className="sticky left-0 z-10 break-words bg-white px-3 py-2 text-left text-sm font-semibold text-slate-900">{row.name}</th>
                      {days.map((day) => <td key={day} className="p-1 align-top">{cell(row, day)}</td>)}
                      <td className="px-2 py-2 text-center text-sm font-bold text-slate-900">{row.worked}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t border-slate-300 bg-slate-50 text-slate-800">
                    <th scope="row" className="sticky left-0 z-10 bg-slate-50 px-3 py-3 text-left font-bold">Working and cover</th>
                    {days.map((day) => <td key={day} className="py-3 text-center text-sm font-bold">{booked.filter((s) => s.date === day).length}</td>)}
                    <td className="py-3 text-center text-sm font-bold">{booked.length}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </>
        )}

      {openShift && <ShiftDetailModal key={openShift.id} shift={openShift} onClose={() => setOpenShift(null)} onEdit={() => { setOpenShift(null); setEditing(openShift.id); }} />}
      {editing && <EditShiftModal shiftId={editing} onClose={() => setEditing(null)} />}
      {adding && <AddShiftModal open onClose={() => setAdding(null)} clinicianId={adding.clinicianId} date={adding.date} />}
    </section>
  );
}
