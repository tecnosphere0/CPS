import React, { useId, useMemo } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { Button } from "../../../components/ui/Button";
import { NativeSelect } from "../../../components/ui/select";
import { NO_FILTERS, Option, STATUS_LABELS, ShiftFilters, filterOptions, filterShifts, hasFilters } from "./rotaCalendar";
import { CalendarView, useRotaCalendar } from "./rotaCalendarQuery";
import { dayInMonth, formatDate, monthOf, ukToday } from "./rotaDates";
import { plural } from "./rotaMessages";

const MONTHS: Option[] = Array.from({ length: 12 }, (_, i) => ({
  value: String(i + 1),
  label: formatDate(`2000-${String(i + 1).padStart(2, "0")}-01`, { month: "long" }),
}));

const STATUSES: Option[] = Object.entries(STATUS_LABELS).map(([value, label]) => ({ value, label }));

interface FilterSelectProps {
  label: string;
  all?: string;
  options: Option[];
  value: string;
  onChange: (value: string) => void;
  children?: React.ReactNode;
}

function FilterSelect({ label, all, options, value, onChange, children }: FilterSelectProps) {
  const id = useId();
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1 block text-xs font-bold text-slate-600">{label}</label>
      <NativeSelect id={id} value={value} onChange={(e) => onChange(e.target.value)} className="h-11 bg-white py-2 focus-visible:ring-blue-600">
        {all && <option value="">{all}</option>}
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        {children}
      </NativeSelect>
    </div>
  );
}

/* ── Client, ops manager, clinician and status ───────────────────────── */

interface ShiftFilterBarProps {
  view: CalendarView;
  date: string;
  filters: ShiftFilters;
  onFiltersChange: (filters: ShiftFilters) => void;
}

function ShiftFilterBar({ view, date, filters, onFiltersChange }: ShiftFilterBarProps) {
  const { shifts, isLoading, error } = useRotaCalendar(view, date);
  const options = useMemo(() => filterOptions(shifts), [shifts]);
  const shown = useMemo(() => filterShifts(shifts, filters).length, [shifts, filters]);

  const select = (key: keyof ShiftFilters, label: string, all: string, list: Option[]) => (
    <FilterSelect label={label} all={all} options={list} value={filters[key]} onChange={(value) => onFiltersChange({ ...filters, [key]: value })}>
      {key === "status" && (
        <optgroup label="Bookings">
          <option value="provisional">Provisional</option>
          <option value="confirmed">Confirmed</option>
        </optgroup>
      )}
      {/* A filter stays set when the next month has no such shift. */}
      {key !== "status" && filters[key] && !list.some((o) => o.value === filters[key]) && <option value={filters[key]}>No shifts in this period</option>}
    </FilterSelect>
  );

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 gap-3 min-[390px]:grid-cols-2 lg:grid-cols-4">
        {select("client", "Client", "All clients", options.clients)}
        {select("opsManager", "Ops manager", "All ops managers", options.opsManagers)}
        {select("clinician", "Clinician", "All clinicians", options.clinicians)}
        {select("status", "Status", "All statuses", STATUSES)}
      </div>
      <div className="flex min-h-10 flex-wrap items-center gap-3">
        <p role="status" className="text-sm text-slate-700">
          {!error && (isLoading ? "Loading shifts…" : hasFilters(filters) ? `${shown} of ${plural(shifts.length, "shift")} shown` : `${plural(shown, "shift")} shown`)}
        </p>
        {hasFilters(filters) && (
          <Button variant="outline" className="h-10" onClick={() => onFiltersChange(NO_FILTERS)}>
            <X size={14} aria-hidden="true" /> Clear filters
          </Button>
        )}
      </div>
    </div>
  );
}

/* ── Month, and the filters of a calendar view ───────────────────────── */

export interface RotaFiltersProps {
  date: string;
  onDateChange: (date: string) => void;
  /** Null on a tab without a calendar. */
  view: CalendarView | null;
  filters: ShiftFilters;
  onFiltersChange: (filters: ShiftFilters) => void;
}

export default function RotaFilters({ date, onDateChange, view, filters, onFiltersChange }: RotaFiltersProps) {
  const { month, year } = monthOf(date);
  const thisYear = monthOf(ukToday()).year;
  const years = [...new Set([year, ...Array.from({ length: 5 }, (_, i) => thisYear - 1 + i)])].sort((a, b) => a - b);

  const step = (months: number) => {
    const moved = new Date(Date.UTC(year, month - 1 + months, 1));
    onDateChange(dayInMonth(moved.getUTCMonth() + 1, moved.getUTCFullYear()));
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <Button variant="outline" className="h-11 w-11 !px-0" aria-label="Previous month" onClick={() => step(-1)}><ChevronLeft size={16} aria-hidden="true" /></Button>
        <div className="w-32">
          <FilterSelect label="Month" options={MONTHS} value={String(month)} onChange={(m) => onDateChange(dayInMonth(Number(m), year))} />
        </div>
        <div className="w-[5.5rem]">
          <FilterSelect label="Year" options={years.map((y) => ({ value: String(y), label: String(y) }))} value={String(year)} onChange={(y) => onDateChange(dayInMonth(month, Number(y)))} />
        </div>
        <Button variant="outline" className="h-11 w-11 !px-0" aria-label="Next month" onClick={() => step(1)}><ChevronRight size={16} aria-hidden="true" /></Button>
        <Button variant="outline" className="h-11" onClick={() => onDateChange(ukToday())}>Today</Button>
      </div>
      {view && <ShiftFilterBar view={view} date={date} filters={filters} onFiltersChange={onFiltersChange} />}
    </div>
  );
}
