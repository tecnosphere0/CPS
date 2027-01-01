import React, { useState } from "react";
import { AlertTriangle, CheckCircle2, Pencil, UserPlus } from "lucide-react";
import { useGapTracker, type GapWindow, type RotaGap } from "../../../hooks/useRota";
import { useAuth } from "../../../context/AuthContext";
import { canEditRota } from "../../../config/rotaRoleVisibility";
import EmptyState from "../../../components/shared/EmptyState";
import { Button } from "../../../components/ui/Button";
import CoverBookingModal, { type CoverTarget } from "./CoverBookingModal";
import GapChangeDialog from "./GapChangeDialog";
import { BandBadge, CoverTable, FilterSelect, labelOptions, Loading, OpsManagerSelect, QueryError, StatTile, TOUCH, type CoverColumn } from "./CoverParts";
import {
  BAND_LABELS, count, formatDay, formatHours, formatMoment, formatMonth, formatTimes, GAP_WINDOWS, groupGapsByMonth, REASON_LABELS,
  gapToChange, type GapToChange, REQUEST_STATUS_LABELS, targetOfGap,
} from "./coverHelpers";

const BANDS = Object.keys(BAND_LABELS) as RotaGap["urgency_band"][];

const COLUMNS: CoverColumn<RotaGap>[] = [
  {
    label: "Date and time",
    cell: (gap) => (
      <>
        <span className="block whitespace-nowrap font-bold text-slate-900">{formatDay(gap.date)}</span>
        <span className="block text-slate-700">{formatTimes(gap.start_time, gap.end_time)}</span>
        <span className="block text-slate-600">{formatHours(gap.hours)}</span>
      </>
    ),
  },
  {
    label: "Practice and client",
    cell: (gap) => (
      <>
        <span className="block font-semibold text-slate-900">{gap.practice_name || "Practice not named"}</span>
        {gap.client_name && gap.client_name !== gap.practice_name && <span className="block text-slate-600">{gap.client_name}</span>}
      </>
    ),
  },
  {
    label: "Reason",
    cell: (gap) => (
      <>
        <span className="block text-slate-900">{REASON_LABELS[gap.reason]}</span>
        {gap.clinician_name && <span className="block text-slate-600">{gap.clinician_name} is off</span>}
      </>
    ),
  },
  { label: "Ops manager", cell: (gap) => gap.responsible_ops_manager_name },
  {
    label: "Urgency",
    cell: (gap) => (
      <>
        <BandBadge band={gap.urgency_band} />
        {gap.within_48h && (
          <span className="mt-1 flex items-center gap-1 whitespace-nowrap text-xs font-bold text-red-800">
            <AlertTriangle size={13} className="shrink-0" aria-hidden /> Within 48 hours
          </span>
        )}
      </>
    ),
  },
  {
    label: "Cover request",
    cell: ({ cover_request: request }) => request ? (
      <>
        <span className="block text-slate-900">{REQUEST_STATUS_LABELS[request.status] ?? request.status}</span>
        <span className="block text-slate-600">{request.email_sent_at ? `Email sent ${formatMoment(request.email_sent_at)}` : "Email not sent"}</span>
      </>
    ) : <span className="text-slate-600">No request yet</span>,
  },
];

export default function GapReportView() {
  const canEdit = canEditRota(useAuth().user?.role);
  const [period, setPeriod] = useState<GapWindow>("14d");
  const [opsManager, setOpsManager] = useState("");
  const [reason, setReason] = useState("");
  const [target, setTarget] = useState<CoverTarget | null>(null);

  const [changing, setChanging] = useState<GapToChange | null>(null);

  const query = useGapTracker({ window: period, ...(opsManager && { ops_manager: opsManager }), ...(reason && { reason }) });
  const { data } = query;
  const months = data ? groupGapsByMonth(data.gaps, data.by_month) : [];

  const actions = (gap: RotaGap) => {
    if (!gap.can_edit) return null;
    const change = gapToChange(gap);
    const name = `${gap.practice_name || "this gap"} on ${formatDay(gap.date)}`;
    return (
      <div className="flex flex-wrap gap-2 xl:flex-col">
        <Button className={`flex-1 whitespace-nowrap sm:flex-none ${TOUCH}`} onClick={() => setTarget(targetOfGap(gap))} aria-label={`Find cover for ${name}`}>
          <UserPlus size={16} aria-hidden /> Find cover
        </Button>
        {change && (
          <Button variant="outline" className={`flex-1 whitespace-nowrap sm:flex-none ${TOUCH}`} onClick={() => setChanging(change)} aria-label={`Change the gap at ${name}`}>
            <Pencil size={16} aria-hidden /> Change
          </Button>
        )}
      </div>
    );
  };

  return (
    <section aria-labelledby="gap-tracker-title" className="space-y-5 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
      <div>
        <h2 id="gap-tracker-title" className="text-lg font-bold text-slate-900">Rota gap tracker</h2>
        <p className="text-sm text-slate-600">Shifts that nobody is booked for yet, month by month.</p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <FilterSelect label="Period" value={period} onChange={(value) => setPeriod(value as GapWindow)}>{labelOptions(GAP_WINDOWS)}</FilterSelect>
        <OpsManagerSelect value={opsManager} onChange={setOpsManager} managers={data?.ops_managers ?? []} />
        <FilterSelect label="Reason" value={reason} onChange={setReason}>
          <option value="">All reasons</option>
          {labelOptions(REASON_LABELS)}
        </FilterSelect>
      </div>

      {query.isPending && <Loading text="Loading gaps" />}
      {query.isError && <QueryError query={query} text="The gaps could not be loaded." />}

      {data && (
        <>
          <p role="status" className="text-sm font-semibold text-slate-700">
            {query.isPlaceholderData ? "Updating the list" : `${count(data.total, "gap")} found`}
          </p>

          <dl className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-5">
            <StatTile label={<span className="font-bold text-red-800">Within 48 hours</span>} value={data.urgent} className="col-span-2 border-red-300 bg-red-50 lg:col-span-1" />
            {BANDS.map((band) => <StatTile key={band} label={<BandBadge band={band} />} value={data.by_band[band] ?? 0} />)}
          </dl>

          {months.length === 0 && <EmptyState icon={CheckCircle2} title="No gaps for this period and these filters" />}

          {months.map(({ month, total, hours, gaps }) => (
            <section key={month} aria-labelledby={`gaps-${month}`} className="space-y-3">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                <h3 id={`gaps-${month}`} className="text-base font-bold text-slate-900">{formatMonth(month)}</h3>
                <p className="text-sm text-slate-600">{count(total, "gap")}, {formatHours(hours)}</p>
              </div>
              <CoverTable caption={`Gaps in ${formatMonth(month)}`} columns={COLUMNS} rows={gaps} rowKey={(gap) => gap.gap_id} action={canEdit ? actions : undefined} />
            </section>
          ))}
        </>
      )}

      <CoverBookingModal open={!!target} onClose={() => setTarget(null)} gap={target} />
      {changing && <GapChangeDialog gap={changing} onClose={() => setChanging(null)} />}
    </section>
  );
}
