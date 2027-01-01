/** TrainingDashboard.tsx: the figures of training and supervision on one screen, each with a link to its own screen (TRN 15). */
import React from "react";
import { AlertTriangle, ArrowRight, CalendarCheck, ClipboardCheck, GraduationCap } from "lucide-react";
import { Link } from "react-router-dom";
import { ComplianceBar } from "../../components/compliance/ComplianceBar";
import DashShell from "../../components/DashShell";
import { PersonLink, Problem } from "../../components/training/parts";
import { sessionPath, sessionTitle, sessionTypeLabel, TRAINING_PAGES } from "../../config/training";
import { useAlerts, useCppeList, useSessionList, useTracker } from "../../hooks/useTraining";
import { fmtDate } from "../../lib/formatters";
import { countRag, ukToday, type RagKey } from "../../lib/training";

/** The first and the last day of this month in the UK. */
export function thisMonth(now = new Date()): { from: string; to: string } {
  const today = ukToday(now);
  const [year, month] = today.split("-").map(Number);
  return { from: `${today.slice(0, 7)}-01`, to: `${today.slice(0, 7)}-${new Date(Date.UTC(year, month, 0)).getUTCDate()}` };
}

/** What the card says while there is no figure; a figure is never made up. */
const shown = <T,>({ data, isError }: { data?: T; isError: boolean }, card: (data: T) => { value: string; sub: string }) =>
  data !== undefined ? card(data) : isError ? { value: "–", sub: "Not available" } : { value: "…", sub: "Loading" };

const Panel = ({ id, title, to, link, query, children }: { id: string; title: string; to: string; link: string; query: { isError: boolean; error: unknown; data?: any }; children: React.ReactNode }) => (
  <section aria-labelledby={id} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h2 id={id} className="text-base font-bold text-slate-800">{title}</h2>
      <Link to={to} className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-blue-700 hover:underline sm:min-h-0">{link} <ArrowRight size={14} aria-hidden /></Link>
    </div>
    {query.isError ? <Problem error={query.error} /> : query.data === undefined ? <p className="text-sm text-slate-600">Loading…</p> : children}
  </section>
);

const RAG_PARTS: [RagKey, string, string][] = [["green", "Green", "bg-green-600"], ["amber", "Amber", "bg-amber-500"], ["red", "Red", "bg-red-600"], ["none", "No session this month", "bg-slate-300"]];
/** One bar for all clinicians, with the numbers in words next to the colours. */
function RagOverview({ clinicians }: { clinicians: any[] }) {
  const counts = countRag(clinicians);
  const unconfirmed = clinicians.filter((c) => c.ragFrom?.autoConfirmed).length;
  return (
    <>
      <div aria-hidden className="flex h-4 gap-0.5 overflow-hidden rounded-full bg-slate-100">
        {RAG_PARTS.filter(([key]) => counts[key]).map(([key, , colour]) => <span key={key} className={colour} style={{ flexGrow: counts[key], flexBasis: 0 }} />)}
      </div>
      <ul className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {RAG_PARTS.map(([key, label, colour]) => (
          <li key={key}>
            <Link to={`${TRAINING_PAGES.tracker.path}?rag=${key}`} className="flex min-h-11 items-center gap-2 rounded-lg px-1 text-sm text-slate-700 hover:underline">
              <span aria-hidden className={`h-3 w-3 shrink-0 rounded-sm ${colour}`} /> {label}: <strong>{counts[key]}</strong>
            </Link>
          </li>
        ))}
      </ul>
      {unconfirmed > 0 && <p className="mt-2 text-sm text-amber-800">{unconfirmed} of the green {unconfirmed === 1 ? "is" : "are"} not confirmed by a person.</p>}
    </>
  );
}

const TrainingDashboard: React.FC = () => {
  const booked  = useSessionList({ status: "booked", ...thisMonth(), limit: 1 });
  const overdue = useSessionList({ reflection: "overdue", limit: 5 });
  const tracker = useTracker();
  const alerts  = useAlerts();
  const cppe    = useCppeList();
  const latest  = alerts.data?.[0];
  const s       = cppe.data?.summary;

  return (
    <DashShell role="Training & Development" colorClass="bg-green-600" stats={[
      { icon: CalendarCheck,  label: "Supervisions Booked", ...shown(booked, ({ total }) => ({ value: String(total), sub: "This month" })) },
      { icon: ClipboardCheck, label: "Overdue Reflections", ...shown(overdue, ({ total }) => ({ value: String(total), sub: "Past the 7-day deadline" })) },
      { icon: AlertTriangle,  label: "MHRA Not Acknowledged", ...shown(alerts, ([last]) => (last
        ? { value: String(last.sentTo - last.acknowledged), sub: `Latest alert, sent to ${last.sentTo}` } : { value: "0", sub: "No alerts yet" })) },
      // The days used come from Module 08. Until then nobody can be called behind or on track.
      { icon: GraduationCap,  label: "CPPE Behind", ...shown(cppe, ({ summary }) => ({
        value: summary.behind || !summary.notKnown ? String(summary.behind) : "Not known",
        sub: `${summary.enrolled} enrolled${summary.behind && summary.notKnown ? `, ${summary.notKnown} not known` : ""}` })) },
    ]}>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Panel id="rag" title="Supervision this month" to={TRAINING_PAGES.tracker.path} link="Tracker" query={tracker}><RagOverview clinicians={tracker.data?.clinicians ?? []} /></Panel>
        <Panel id="overdue" title="Overdue reflections" to={`${TRAINING_PAGES.remote.path}?reflection=overdue`} link={overdue.data && overdue.data.total > 5 ? `All ${overdue.data.total}` : "Remote supervision"} query={overdue}>
          {overdue.data?.sessions.length ? (
            <ul className="divide-y divide-slate-100">
              {overdue.data.sessions.map((r) => (
                <li key={r._id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                  <PersonLink to={sessionPath(r.clinicianId, r._id)} name={r.clinicianName} />
                  <span className="text-slate-600">{sessionTypeLabel(r.type)} of {sessionTitle(r)}, deadline {fmtDate(r.reflectionOverdueOn)}</span>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-slate-600">No reflection is overdue.</p>}
        </Panel>
        <Panel id="mhra" title="Latest MHRA alert" to={TRAINING_PAGES.mhra.path} link="MHRA alerts" query={alerts}>
          {latest ? (
            <>
              <p className="break-words text-sm font-semibold text-slate-800">{latest.title} <span className="font-normal text-slate-600">({fmtDate(latest.alertDate)})</span></p>
              {latest.sentTo > 0 ? <ComplianceBar percentage={Number(latest.acknowledgedPct)} label="Acknowledged" className="mt-3" /> : null}
              <p className="mt-1 text-sm text-slate-600">Acknowledged by {latest.acknowledged} of {latest.sentTo} clinicians</p>
            </>
          ) : <p className="text-sm text-slate-600">No alerts yet.</p>}
        </Panel>
        <Panel id="cppe" title="CPPE progress" to={TRAINING_PAGES.cppe.path} link="CPPE" query={cppe}>
          {s && (
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {([["Enrolled", s.enrolled], ["On track", s.onTrack], ["Behind", s.behind], ["Progress not known", s.notKnown], ["Over the maximum", s.overLimit], ["Course time over", s.courseEnded]] as [string, number][]).map(([label, n]) => (
                <div key={label}><dt className="text-xs font-semibold text-slate-600">{label}</dt><dd className="text-xl font-bold text-slate-800">{n}</dd></div>
              ))}
            </dl>
          )}
        </Panel>
      </div>
    </DashShell>
  );
};
export default TrainingDashboard;
