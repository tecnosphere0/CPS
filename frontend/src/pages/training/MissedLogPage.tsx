/** MissedLogPage.tsx: the sessions that were missed or cancelled, and whether they were booked again (TRN 08). */
import { useState } from "react";
import { XCircle } from "lucide-react";
import DataTable, { type ColumnDef } from "../../components/ui/DataTable";
import { ModalShell } from "../../components/ui/ModalShell";
import { attempt, cardCls, Choose, PageHead, PersonLink, Problem, TextInput, useAddressValues } from "../../components/training/parts";
import { sessionStatusLabel, sessionTitle, sessionTypeLabel, supervisionTab, trainingAccess } from "../../config/training";
import { useAuth } from "../../context/AuthContext";
import { useClinicianSupervision } from "../../hooks/useClinicianSupervision";
import { useMissedLog, useTrainingChange } from "../../hooks/useTraining";
import { fmtDate } from "../../lib/formatters";
import { countByMonth, LOG_VIEWS, logFilter } from "../../lib/training";
import { trainingService } from "../../services/api";
import { Btn } from "../super-admin/Clinician-Management/panels/shared";

const entryTitle = ({ emptyMonth, date }: any) => sessionTitle({ emptyMonth, scheduledDate: date });

/** Links the new session to a missed one, or takes the link away. */
function Rebook({ entry, onClose }: { entry: any; onClose: () => void }) {
  const { data, error } = useClinicianSupervision(entry.clinicianId);
  const [chosen, setChosen] = useState<string>(entry.rebookedSessionId ?? "");
  const saveM = useTrainingChange((sessionId: string | null) => trainingService.setRebooking(entry.sessionId, sessionId));
  const options = (data?.sessions ?? []).filter((s: any) => s._id !== entry.sessionId && s.scheduledDate)
    .map((s: any): [string, string] => [s._id, `${sessionTitle(s)}: ${sessionTypeLabel(s.type)}, ${sessionStatusLabel(s.status).toLowerCase()}`]);
  const save = async () => {
    if (await attempt(saveM.mutateAsync(chosen || null), chosen ? "Marked as rebooked" : "Marked as needs rebooking", "The change was not saved")) onClose();
  };
  return (
    <ModalShell title={`Rebooking: ${entry.clinicianName}, ${entryTitle(entry)}`} onClose={onClose} footer={
      <>
        <Btn variant="ghost" onClick={onClose} cls="flex-1">Cancel</Btn>
        <Btn onClick={save} disabled={saveM.isPending || chosen === (entry.rebookedSessionId ?? "")} cls="flex-1">Save</Btn>
      </>
    }>
      {error ? <Problem error={error} /> : <Choose label="The new session" value={chosen} onChange={setChosen} options={options} all="None yet: needs rebooking" />}
      <p className="text-xs text-slate-600">Add the new session on the clinician's Supervision tab first; then it is in this list.</p>
    </ModalShell>
  );
}

function Entries({ filter, manage }: { filter: Record<string, string>; manage: boolean }) {
  const { data, isLoading, error } = useMissedLog(filter);
  const [rebooking, setRebooking] = useState<any>(null);
  if (error) return <Problem error={error} />;
  const months = countByMonth(data?.entries ?? []);
  const columns: ColumnDef[] = [
    { id: "clinician", header: "Clinician", render: (e) => <PersonLink to={supervisionTab(e.clinicianId)} name={e.clinicianName} /> },
    { id: "date", header: "Date", render: (e) => <span className="whitespace-nowrap">{entryTitle(e)}</span> },
    { id: "status", header: "Status", render: (e) => <span className={e.status === "missed" ? "font-semibold text-red-700" : "font-semibold text-slate-700"}>{sessionStatusLabel(e.status)}</span> },
    { id: "type", header: "Type", render: (e) => sessionTypeLabel(e.type) },
    { id: "supervisor", header: "Supervisor", render: (e) => e.supervisorName || "—" },
    { id: "reason", header: "Reason", cellClassName: "max-w-xs px-5 py-4", render: (e) => <span className="break-words">{e.reason || "—"}</span> },
    { id: "rebooking", header: "Rebooking", render: (e) => (
      <span className="flex flex-wrap items-center gap-2">
        {e.rebooking === "rebooked" ? `Rebooked for ${fmtDate(e.rebookedDate)}` : <span className="font-semibold text-amber-800">Needs rebooking</span>}
        {manage && <Btn size="sm" variant="ghost" onClick={() => setRebooking(e)}>{e.rebooking === "rebooked" ? "Change" : "Link session"}<span className="sr-only"> for {e.clinicianName}, {entryTitle(e)}</span></Btn>}
      </span>
    ) },
  ];
  return (
    <>
      {months.length > 1 && (
        <section aria-labelledby="by-month" className={cardCls}>
          <h2 id="by-month" className="text-sm font-bold text-slate-800">By month</h2>
          <ul className="mt-2 flex flex-wrap gap-2">
            {months.map(({ month, missed, cancelled }) => (
              <li key={month} className="rounded-xl bg-slate-50 px-3 py-2 text-sm text-slate-700"><strong>{sessionTitle({ emptyMonth: month })}</strong>: {missed} missed, {cancelled} cancelled</li>
            ))}
          </ul>
        </section>
      )}
      <DataTable columns={columns} data={data?.entries} rowKey="sessionId" loading={isLoading} initialPageSize={20} emptyTitle="No missed or cancelled sessions in this period" />
      {rebooking && <Rebook entry={rebooking} onClose={() => setRebooking(null)} />}
    </>
  );
}

export default function MissedLogPage() {
  const { user } = useAuth();
  const [value, change] = useAddressValues();
  const view = LOG_VIEWS.some(([key]) => key === value("view")) ? value("view") : "3m";
  const filter = logFilter(view, value("month"));
  return (
    <div className="space-y-5">
      <PageHead icon={XCircle} title="Missed and Cancelled Sessions" intro={user?.role === "ops_manager" ? "The missed and cancelled supervision of your own staff." : "Every supervision session that was missed or cancelled, and each month without one."} />
      <div className={`${cardCls} grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4`}>
        <Choose label="Period" value={view} onChange={(next) => change({ view: next, ...(next !== "month" && { month: "" }) })} options={LOG_VIEWS} />
        {view === "month" && <TextInput label="Month" type="month" value={value("month")} onChange={(month) => change({ month })} />}
      </div>
      {filter ? <Entries filter={filter} manage={trainingAccess(user?.role).manage} /> : <p className="text-sm text-slate-600">Choose a month.</p>}
    </div>
  );
}
