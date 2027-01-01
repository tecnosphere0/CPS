import React, { useState } from "react";
import { useCoverDashboard, type CoverDashboard } from "../../../hooks/useRota";
import { CoverTable, FilterSelect, labelOptions, Loading, OpsManagerSelect, PercentBar, QueryError, StatTile, type CoverColumn } from "./CoverParts";
import {
  count, COVER_WINDOWS, formatDay, formatHours, formatMonth, formatPercent, londonToday, monthsAround, periodParams, REASON_LABELS,
} from "./coverHelpers";

type ManagerRow = CoverDashboard["by_ops_manager"][number];
type ReasonRow = { label: string; gaps: number; hours: number };
const REASONS = Object.keys(REASON_LABELS) as (keyof typeof REASON_LABELS)[];

const MANAGER_COLUMNS: CoverColumn<ManagerRow>[] = [
  { label: "Ops manager", cell: (row) => <span className="font-bold text-slate-900">{row.name}</span> },
  {
    label: "Hours covered",
    cell: (row) => row.percent_covered == null ? <span className="text-slate-600">No hours needed</span> : (
      <div className="flex max-w-xs items-center gap-3 xl:w-52">
        <PercentBar percent={row.percent_covered} label={`Hours covered, ${row.name}`} />
        <span className="w-14 shrink-0 text-right font-semibold text-slate-900">{formatPercent(row.percent_covered)}</span>
      </div>
    ),
  },
  { label: "Needed", cell: (row) => formatHours(row.hours_needed) },
  { label: "Filled", cell: (row) => formatHours(row.hours_filled) },
  { label: "Not filled", cell: (row) => formatHours(row.hours_not_filled) },
  { label: "Open gaps", cell: (row) => row.open_gaps },
];

const REASON_COLUMNS: CoverColumn<ReasonRow>[] = [
  { label: "Reason", cell: (row) => <span className="font-bold text-slate-900">{row.label}</span> },
  { label: "Gaps", cell: (row) => row.gaps },
  { label: "Hours", cell: (row) => formatHours(row.hours) },
];

export default function CoverDashboardView() {
  const [period, setPeriod] = useState("1m");
  const [opsManager, setOpsManager] = useState("");
  const query = useCoverDashboard({ ...periodParams(period), ...(opsManager && { ops_manager: opsManager }) });
  const { data } = query;

  return (
    <section aria-labelledby="cover-dashboard-title" className="space-y-5 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
      <div>
        <h2 id="cover-dashboard-title" className="text-lg font-bold text-slate-900">Cover gap dashboard</h2>
        <p className="text-sm text-slate-600">How many of the hours in the base pattern have a clinician booked.</p>
      </div>

      <div className="grid gap-3 sm:max-w-2xl sm:grid-cols-2">
        <FilterSelect label="Period" value={period} onChange={setPeriod}>
          <optgroup label="From today">{labelOptions(COVER_WINDOWS)}</optgroup>
          <optgroup label="One calendar month">
            {monthsAround(londonToday(), 6, 6).map((month) => <option key={month} value={month}>{formatMonth(month)}</option>)}
          </optgroup>
        </FilterSelect>
        <OpsManagerSelect value={opsManager} onChange={setOpsManager} managers={data?.ops_managers ?? []} />
      </div>

      {query.isPending && <Loading text="Loading the dashboard" />}
      {query.isError && <QueryError query={query} text="The dashboard could not be loaded." />}

      {data && (
        <>
          <p role="status" className="text-sm font-semibold text-slate-700">
            {query.isPlaceholderData ? "Updating the figures" : `${formatDay(data.from)} to ${formatDay(data.to)}`}
          </p>
          <Figures data={data} />

          <section aria-labelledby="cover-by-manager" className="space-y-3">
            <h3 id="cover-by-manager" className="text-base font-bold text-slate-900">By ops manager</h3>
            {data.by_ops_manager.length === 0
              ? <p className="text-sm text-slate-600">No hours are needed in this period.</p>
              : <CoverTable caption="Cover by ops manager" columns={MANAGER_COLUMNS} rows={data.by_ops_manager} rowKey={(row) => row.id ?? "unassigned"} />}
          </section>

          <section aria-labelledby="cover-by-reason" className="space-y-3">
            <h3 id="cover-by-reason" className="text-base font-bold text-slate-900">Gaps by reason</h3>
            <CoverTable caption="Gaps by reason" columns={REASON_COLUMNS} rowKey={(row) => row.label}
              rows={REASONS.map((reason) => ({ label: REASON_LABELS[reason], ...data.by_reason[reason] }))} />
          </section>
        </>
      )}
    </section>
  );
}

function Figures({ data }: { data: CoverDashboard }) {
  const { percent_covered: covered, percent_not_covered: notCovered } = data;
  return (
    <>
      <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 sm:p-5">
        {covered == null || notCovered == null
          ? <p className="text-2xl font-extrabold text-slate-900">No hours needed</p>
          : (
            <>
              <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
                <p className="text-sm text-slate-700"><span className="mr-1.5 text-4xl font-extrabold text-slate-900">{formatPercent(covered)}</span> covered</p>
                <p className="text-sm text-slate-700"><span className="mr-1 text-xl font-bold text-slate-900">{formatPercent(notCovered)}</span> not covered</p>
              </div>
              <PercentBar percent={covered} label="Hours covered" />
            </>
          )}
        {data.hours_not_generated > 0 && (
          <p className="mt-3 text-sm text-slate-700">
            {formatHours(data.hours_not_generated)} of the {formatHours(data.hours_not_filled)} not filled are in months for which no rota was generated yet.
          </p>
        )}
      </div>
      <dl className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatTile label="Hours needed" value={data.hours_needed.toLocaleString("en-GB")} note={count(data.slots, "shift")} />
        <StatTile label="Hours filled" value={data.hours_filled.toLocaleString("en-GB")} note={count(data.slots_filled, "shift")} />
        <StatTile label="Hours not filled" value={data.hours_not_filled.toLocaleString("en-GB")} note={count(data.slots - data.slots_filled, "shift")} />
        <StatTile label="Open gaps" value={data.open_gaps.toLocaleString("en-GB")} />
      </dl>
    </>
  );
}
