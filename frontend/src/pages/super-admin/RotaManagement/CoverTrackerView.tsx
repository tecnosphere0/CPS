import React, { useState } from "react";
import { AlertTriangle, CheckCircle2, ListChecks, Pencil, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { useCoverTracker, useSetExperienceOptions, type CoverRequestRow } from "../../../hooks/useRota";
import { useAuth } from "../../../context/AuthContext";
import { canEditRota } from "../../../config/rotaRoleVisibility";
import EmptyState from "../../../components/shared/EmptyState";
import { Button } from "../../../components/ui/Button";
import CoverBookingModal, { type CoverTarget } from "./CoverBookingModal";
import GapChangeDialog from "./GapChangeDialog";
import { CoverDialog, CoverTable, ErrorMessage, ExperienceTags, FilterSelect, labelOptions, Loading, QueryError, TOUCH, type CoverColumn } from "./CoverParts";
import {
  alertsFirst, count, formatDay, formatHours, formatMoment, formatTimes, gapToChange, type GapToChange, REASON_LABELS, REQUEST_STATUS_LABELS, serverMessage, targetOfRequest,
} from "./coverHelpers";

const COLUMNS: CoverColumn<CoverRequestRow>[] = [
  {
    label: "Shift",
    cell: (request) => (
      <>
        {request.unfilled_alert && (
          <span className="mb-1.5 flex items-start gap-1.5 font-bold text-red-800">
            <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden /> Unfilled, starts in less than 24 hours
          </span>
        )}
        <span className="block whitespace-nowrap font-bold text-slate-900">{formatDay(request.date)}</span>
        <span className="block text-slate-700">{formatTimes(request.start_time, request.end_time)}</span>
        <span className="block text-slate-600">{formatHours(request.hours_needed)}</span>
      </>
    ),
  },
  {
    label: "Practice",
    cell: (request) => (
      <>
        <span className="block font-semibold text-slate-900">{request.practice_name || "Practice not named"}</span>
        <span className="block text-slate-600">{REASON_LABELS[request.reason]}</span>
      </>
    ),
  },
  { label: "Ops manager", cell: (request) => request.responsible_ops_manager_name },
  {
    label: "Status",
    cell: (request) => (
      <>
        <span className="block font-semibold text-slate-900">{REQUEST_STATUS_LABELS[request.status] ?? request.status}</span>
        {request.filled_by_name && <span className="block text-slate-600">By {request.filled_by_name}</span>}
        {request.filled_at && <span className="block text-slate-600">{formatMoment(request.filled_at)}</span>}
      </>
    ),
  },
  {
    label: "Raised and emailed",
    cell: (request) => (
      <>
        <span className="block text-slate-700">Raised {formatMoment(request.raised_at)}</span>
        <span className="block text-slate-600">{request.email_sent_at ? `Email sent ${formatMoment(request.email_sent_at)}` : "Email not sent"}</span>
      </>
    ),
  },
  { label: "Experience needed", cell: (request) => <ExperienceTags options={request.experience_options} /> },
];

export default function CoverTrackerView() {
  const canEdit = canEditRota(useAuth().user?.role);
  const [status, setStatus] = useState("open");
  const [target, setTarget] = useState<CoverTarget | null>(null);
  const [experienceOf, setExperienceOf] = useState<CoverRequestRow | null>(null);

  const [changing, setChanging] = useState<GapToChange | null>(null);

  const query = useCoverTracker({ status });
  const { data } = query;

  const actions = (request: CoverRequestRow) => {
    if (!request.can_edit || request.status !== "open") return null;
    const change = gapToChange(request);
    const shift = `${request.practice_name || "this shift"} on ${formatDay(request.date)}`;
    return (
      <div className="flex flex-wrap gap-2 xl:flex-col">
        <Button className={`flex-1 whitespace-nowrap sm:flex-none ${TOUCH}`} onClick={() => setTarget(targetOfRequest(request))} aria-label={`Find cover for ${shift}`}>
          <UserPlus size={16} aria-hidden /> Find cover
        </Button>
        <Button variant="outline" className={`flex-1 whitespace-nowrap sm:flex-none ${TOUCH}`} onClick={() => setExperienceOf(request)} aria-label={`Experience needed for ${shift}`}>
          <ListChecks size={16} aria-hidden /> Experience needed
        </Button>
        {change && (
          <Button variant="outline" className={`flex-1 whitespace-nowrap sm:flex-none ${TOUCH}`} onClick={() => setChanging(change)} aria-label={`Change the gap at ${shift}`}>
            <Pencil size={16} aria-hidden /> Change
          </Button>
        )}
      </div>
    );
  };

  return (
    <section aria-labelledby="cover-tracker-title" className="space-y-5 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 id="cover-tracker-title" className="text-lg font-bold text-slate-900">Cover tracker</h2>
          <p className="text-sm text-slate-600">Cover requests for shifts from today on.</p>
        </div>
        <div className="sm:w-56">
          <FilterSelect label="Status of the request" value={status} onChange={setStatus}>
            {labelOptions(REQUEST_STATUS_LABELS)}
            <option value="all">All</option>
          </FilterSelect>
        </div>
      </div>

      {query.isPending && <Loading text="Loading cover requests" />}
      {query.isError && <QueryError query={query} text="The cover requests could not be loaded." />}

      {data && (
        <>
          <p role="status" className="text-sm font-semibold text-slate-700">
            {query.isPlaceholderData
              ? "Updating the list"
              : `${count(data.total, "cover request")} found${data.alerts ? `, ${data.alerts} unfilled less than 24 hours before the shift` : ""}`}
          </p>
          {data.requests.length === 0
            ? <EmptyState icon={CheckCircle2} title="No cover requests with this status" />
            : (
              <CoverTable caption="Cover requests" columns={COLUMNS} rows={alertsFirst(data.requests)} rowKey={(request) => request.id}
                action={canEdit ? actions : undefined}
                rowClass={(request) => request.unfilled_alert && "border-red-300 bg-red-50 hover:bg-red-50"} />
            )}
        </>
      )}

      <CoverBookingModal open={!!target} onClose={() => setTarget(null)} gap={target} />
      {changing && <GapChangeDialog gap={changing} onClose={() => setChanging(null)} />}
      {experienceOf && data && <ExperienceDialog request={experienceOf} choices={data.experience_choices} onClose={() => setExperienceOf(null)} />}
    </section>
  );
}

function ExperienceDialog({ request, choices, onClose }: { request: CoverRequestRow; choices: string[]; onClose: () => void }) {
  const [chosen, setChosen] = useState<string[]>(request.experience_options);
  const save = useSetExperienceOptions({
    onSuccess: () => { toast.success("Experience needed saved"); onClose(); },
  });
  const toggle = (choice: string) => setChosen((now) => now.includes(choice) ? now.filter((c) => c !== choice) : [...now, choice]);

  return (
    <CoverDialog
      onClose={onClose}
      title="Experience needed"
      description={`${request.practice_name || "Practice not named"}, ${formatDay(request.date)}, ${formatTimes(request.start_time, request.end_time)}`}
      footer={
        <>
          {save.isError && <ErrorMessage>{serverMessage(save.error, "The experience needed could not be saved.")}</ErrorMessage>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" className={TOUCH} onClick={onClose}>Cancel</Button>
            <Button className={TOUCH} isLoading={save.isPending} disabled={!choices.length}
              onClick={() => save.mutate({ id: request.id, experience_options: choices.filter((choice) => chosen.includes(choice)) })}>
              Save
            </Button>
          </div>
        </>
      }
    >
      {choices.length === 0 ? <p className="text-sm text-slate-600">There are no experience options to choose from.</p> : (
        <fieldset>
          <legend className="mb-2 text-sm font-semibold text-slate-700">Tick what the clinician needs experience of</legend>
          <div className="grid gap-x-4 sm:grid-cols-2">
            {choices.map((choice) => (
              <label key={choice} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-2 text-sm text-slate-900 hover:bg-slate-50">
                <input type="checkbox" className="h-5 w-5 shrink-0 accent-blue-600" checked={chosen.includes(choice)} onChange={() => toggle(choice)} />
                {choice}
              </label>
            ))}
          </div>
        </fieldset>
      )}
    </CoverDialog>
  );
}
