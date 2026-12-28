import { ArrowRight } from "lucide-react";
import { Link } from "react-router-dom";
import { cppeDays, reflectionLabel, sessionTitle } from "../../config/training";
import { useClinicianCPPE } from "../../hooks/useClinicianCPPE";
import { useClinicianSupervision } from "../../hooks/useClinicianSupervision";
import { useAlerts, useFramework } from "../../hooks/useTraining";
import { fmtDate } from "../../lib/formatters";
import { trainingToDo } from "../../lib/training";

const linkCls = "inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-blue-700 hover:underline sm:min-h-0";

/** On the clinician's home page: their reflections, MHRA alerts and self-assessment that wait, the next session and CPPE (TRN 13). */
export function MyTrainingCard({ clinicianId }: { clinicianId?: string }) {
  const sessions = useClinicianSupervision(clinicianId ?? "");
  const alerts = useAlerts();
  const framework = useFramework(clinicianId);
  const cppe = useClinicianCPPE(clinicianId ?? "").data?.cppe;
  if (!clinicianId) return null;
  if (sessions.isError || alerts.isError || framework.isError) {
    return <p role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-700">Your training could not be loaded. Please try again later.</p>;
  }
  if (!sessions.data || !alerts.data || !framework.data) return null;

  const { reflections, unread, selfAssessment, next } = trainingToDo(sessions.data.sessions, alerts.data, framework.data.frameworkRequest);
  const nothing = !reflections.length && !unread.length && !selfAssessment;
  return (
    <section aria-labelledby="my-training" className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6">
      <h3 id="my-training" className="mb-3 font-semibold text-slate-800">My Training</h3>
      {nothing && <p className="text-sm text-slate-600">Nothing is waiting for you.</p>}
      <ul className="divide-y divide-slate-100">
        {unread.map((a) => (
          <li key={a._id} className="flex flex-wrap items-center justify-between gap-x-4 py-2">
            <span className="min-w-0 break-words text-sm text-slate-700">MHRA alert to acknowledge: <strong>{a.title}</strong></span>
            <Link to="/portal/clinician/mhra" className={linkCls}>Read and acknowledge <ArrowRight size={14} aria-hidden /></Link>
          </li>
        ))}
        {reflections.map((s) => (
          <li key={s._id} className="flex flex-wrap items-center justify-between gap-x-4 py-2">
            <span className={`text-sm ${s.reflectionStatus === "overdue" ? "font-semibold text-red-700" : "text-slate-700"}`}>
              {reflectionLabel(s.reflectionStatus)}: session of {sessionTitle(s)}{s.reflectionOverdueOn && `, deadline ${fmtDate(s.reflectionOverdueOn)}`}
            </span>
            <Link to="/portal/clinician/remote-supervision" className={linkCls}>Write reflection <ArrowRight size={14} aria-hidden /></Link>
          </li>
        ))}
        {selfAssessment && (
          <li className="flex flex-wrap items-center justify-between gap-x-4 py-2">
            <span className="text-sm text-slate-700">Your competency self-assessment is asked for</span>
            <Link to="/portal/clinician/competencies" className={linkCls}>Fill it in <ArrowRight size={14} aria-hidden /></Link>
          </li>
        )}
      </ul>
      <dl className="mt-3 flex flex-wrap gap-x-8 gap-y-2 border-t border-slate-100 pt-3 text-sm">
        <div><dt className="text-xs font-semibold text-slate-600">Next supervision</dt><dd className="font-semibold text-slate-800">{next ? sessionTitle(next) : "None booked"}</dd></div>
        {cppe?.status === "enrolled" && (
          <div><dt className="text-xs font-semibold text-slate-600">CPPE days</dt><dd className="font-semibold text-slate-800">{cppeDays(cppe)}{cppe.monthsRemaining !== null && ` · ${cppe.monthsRemaining} months remaining`}</dd></div>
        )}
      </dl>
    </section>
  );
}
