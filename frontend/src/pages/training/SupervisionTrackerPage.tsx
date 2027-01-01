/**
 * SupervisionTrackerPage.tsx: every clinician with their RAG status, last and next session and last change, and the state
 * of the calendar sync (TRN 01, TRN 02). The API gives an ops_manager their own staff and decides who may change what.
 */
import { useState } from "react";
import { CalendarCheck, CalendarX2, CheckCircle2 } from "lucide-react";
import DataTable, { type ColumnDef } from "../../components/ui/DataTable";
import SessionChoiceModal, { type SessionChoice } from "../../components/training/SessionChoiceModal";
import { attempt, cardCls, Choose, CountButtons, Flag, PageHead, PersonLink, Problem, Rag, TextInput, useAddressValues } from "../../components/training/parts";
import { calendarContradicts, calendarNote, FROM_CALENDAR, olderEntriesText, sessionStatusLabel, sessionTitle, sessionTypeLabel, supervisionTab, trainingAccess } from "../../config/training";
import { useAuth } from "../../context/AuthContext";
import { useSetSessionStatus } from "../../hooks/useClinicianSupervision";
import { useTracker } from "../../hooks/useTraining";
import { fmtDate, fmtTimestamp } from "../../lib/formatters";
import { countRag, needsAttention, trackerRows } from "../../lib/training";
import { Btn } from "../super-admin/Clinician-Management/panels/shared";

/** TRN 02: a sync that failed is shown, with what it means until it works again. */
function CalendarSync({ sync }: { sync: any }) {
  if (!sync.connected) {
    return <p className={`${cardCls} text-sm text-slate-600`}>The supervisors' calendars are not connected yet. Every status here comes from the sessions recorded in this system, and no session is booked from a calendar.</p>;
  }
  const failed = sync.calendars.filter((c: any) => c.status === "failed");
  if (failed.length) {
    return (
      <div role="alert" className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
        <p className="flex items-center gap-2 font-bold"><CalendarX2 size={16} aria-hidden /> {failed.length === 1 ? "A calendar cannot be read" : `${failed.length} calendars cannot be read`}</p>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          {failed.map((c: any) => <li key={c.supervisorId}><strong>{c.supervisorName}</strong>, since {fmtTimestamp(c.failedSince)}: {c.error} Last read {fmtTimestamp(c.lastSuccessAt)}.</li>)}
        </ul>
        <p className="mt-2">The last known status is kept. Until the calendar can be read, new meetings are not booked, past bookings with its owner are not confirmed by themselves, and its owner gets no notice when a clinician they are meeting is absent.</p>
      </div>
    );
  }
  return (
    <details className={`${cardCls} text-sm text-slate-600`}>
      <summary className="flex cursor-pointer items-center gap-2 font-semibold text-slate-700"><CheckCircle2 size={16} className="text-green-700" aria-hidden /> The supervisors' calendars are read</summary>
      <ul className="mt-2 space-y-1">{sync.calendars.map((c: any) => <li key={c.supervisorId}>{c.supervisorName}: last read {fmtTimestamp(c.lastSuccessAt)}</li>)}</ul>
    </details>
  );
}

const SessionText = ({ session }: { session: any }) => (session ? (
  <span className="block md:min-w-32">
    <span className="font-semibold text-slate-800">{sessionTitle(session)}</span>
    <span className="block text-xs text-slate-600">{sessionTypeLabel(session.type)}, {sessionStatusLabel(session.status).toLowerCase()}</span>
    {session.source === "calendar" && <span className="block text-xs text-slate-600">{FROM_CALENDAR}</span>}
    {calendarContradicts(session) && <Flag>{calendarNote(session)}</Flag>}
  </span>
) : <>—</>);

/** What a person has to look at, apart from the colour. */
const Attention = ({ row }: { row: any }) => (needsAttention(row) ? (
  <span className="block md:min-w-40 space-y-1">
    {row.toConfirm > 0 && <Flag>{row.toConfirm} past {row.toConfirm === 1 ? "booking" : "bookings"} to mark</Flag>}
    {row.autoConfirmed > 0 && <Flag>{row.autoConfirmed} not confirmed by a person</Flag>}
    {row.unrecordedMeeting && <Flag>Meeting on {fmtDate(row.unrecordedMeeting.day)} in the calendar, no session recorded</Flag>}
    {row.calendarFailed && <Flag>The supervisor's calendar cannot be read</Flag>}
  </span>
) : <>—</>);

/** The changes for one clinician. The session changed is the one the colour comes from. */
function Actions({ row, onChoose }: { row: any; onChoose: (choice: SessionChoice & { clinicianId: string }) => void }) {
  const { user } = useAuth();
  const access = trainingAccess(user?.role);
  const statusM = useSetSessionStatus(row.clinicianId);
  const coloured = row.ragFrom ?? row.nextSession ?? row.lastSession;
  const last = row.lastSession;
  return (
    <span className="flex flex-wrap gap-1.5">
      {access.manage && last?.autoConfirmed && (
        <Btn size="sm" variant="success" disabled={statusM.isPending}
          onClick={() => attempt(statusM.mutateAsync({ sessionId: last._id, data: { status: "attended" } }), "Attendance confirmed", "The change was not saved")}>
          Confirm<span className="sr-only"> that {row.clinicianName} attended on {sessionTitle(last)}</span>
        </Btn>
      )}
      {access.manage && last && (last.autoConfirmed || last.status === "booked") && (
        <Btn size="sm" variant="ghost" onClick={() => onChoose({ kind: "status", session: last, clinicianId: row.clinicianId })}>Mark as<span className="sr-only">: the last session of {row.clinicianName}</span></Btn>
      )}
      {access.changeRag && coloured && (
        <Btn size="sm" variant="ghost" onClick={() => onChoose({ kind: "rag", session: coloured, clinicianId: row.clinicianId })}>Change RAG<span className="sr-only"> of {row.clinicianName}</span></Btn>
      )}
    </span>
  );
}

export default function SupervisionTrackerPage() {
  const { user } = useAuth();
  const { data, isLoading, error } = useTracker();
  const [value, change] = useAddressValues();
  const [choice, setChoice] = useState<(SessionChoice & { clinicianId: string }) | null>(null);
  const access = trainingAccess(user?.role);
  const clinicians: any[] = data?.clinicians ?? [];
  const counts = countRag(clinicians);
  const rag = value("rag") || "all";
  const rows = trackerRows(clinicians, { rag, search: value("search"), supervisor: value("supervisor"), attention: value("attention") === "1" });
  const supervisors = [...new Map(clinicians.filter((c) => c.supervisorId).map((c): [string, string] => [c.supervisorId, c.supervisorName])).entries()].sort((a, b) => a[1].localeCompare(b[1]));

  const columns: ColumnDef[] = [
    { id: "clinician", header: "Clinician", render: (r) => <PersonLink to={supervisionTab(r.clinicianId)} name={r.clinicianName} /> },
    { id: "rag", header: "RAG", render: (r) => (
      <span className="block md:min-w-28">
        <Rag status={r.ragStatus} autoConfirmed={r.ragFrom?.autoConfirmed} />
        {/* A month is red for having had no session once it is over, so it is named. */}
        {r.ragFrom?.emptyMonth && <span className="mt-1 block text-xs text-slate-600">No session in {sessionTitle(r.ragFrom)}</span>}
        {!r.ragStatus && <span className="block text-xs text-slate-600">No session this month{r.olderEntries && <span className="block">{olderEntriesText(r.olderEntries)}</span>}</span>}
      </span>
    ) },
    { id: "last", header: "Last session", render: (r) => <SessionText session={r.lastSession} /> },
    { id: "next", header: "Next session", render: (r) => <SessionText session={r.nextSession} /> },
    { id: "supervisor", header: "Supervisor", render: (r) => r.supervisorName || "—" },
    { id: "changed", header: "Last change", render: (r) => <span className="whitespace-nowrap">{fmtTimestamp(r.lastChangeAt)}</span> },
    { id: "attention", header: "To look at", render: (r) => <Attention row={r} /> },
    ...(access.changeRag ? [{ id: "actions", header: <span className="sr-only">Actions</span>, mobileLabel: "Actions", render: (r: any) => <Actions row={r} onChoose={setChoice} /> }] : []),
  ];

  return (
    <div className="space-y-5">
      <PageHead icon={CalendarCheck} title="Supervision Tracker" intro={`The supervision status of ${user?.role === "ops_manager" ? "your own staff" : "all current clinicians"}. The colour is that of this month's session.`} />
      {error ? <Problem error={error} /> : (
        <>
          {data && <CalendarSync sync={data.calendarSync} />}
          <CountButtons label="RAG status" value={rag} onChange={(key) => change({ rag: key === "all" ? "" : key })} choices={[
            ["all", "All", data && clinicians.length], ["red", "Red", data && counts.red, "text-red-700"], ["amber", "Amber", data && counts.amber, "text-amber-700"],
            ["green", "Green", data && counts.green, "text-green-700"], ["none", "No session this month", data && counts.none],
          ]} />
          <div className={`${cardCls} grid grid-cols-1 gap-3 sm:grid-cols-3`}>
            <TextInput label="Name" type="search" value={value("search")} onChange={(search) => change({ search })} placeholder="Search by name" maxLength={100} />
            <Choose label="Supervisor" value={value("supervisor")} onChange={(supervisor) => change({ supervisor })} options={supervisors} all="All supervisors" />
            <Choose label="Show" value={value("attention")} onChange={(attention) => change({ attention })} options={[["1", "Only those to look at"]]} all="Everyone" />
          </div>
          <DataTable columns={columns} data={rows} rowKey="clinicianId" loading={isLoading} initialPageSize={20} emptyTitle="No clinicians found" />
        </>
      )}
      {choice && <SessionChoiceModal {...choice} onClose={() => setChoice(null)} />}
    </div>
  );
}
