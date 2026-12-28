import { useState } from "react";
import { FileText } from "lucide-react";
import { useSessionForm, useTrainingChange } from "../../hooks/useTraining";
import { trainingService } from "../../services/api";
import { fmtDate, fmtTimestamp } from "../../lib/formatters";
import { Btn } from "../../pages/super-admin/Clinician-Management/panels/shared";
import { attempt, cardCls, Problem } from "./parts";

const DETAILS: [string, string][] = [
  ["fullName", "Clinician"], ["clinicianType", "Type"], ["gphcNumber", "GPhC number"], ["contractType", "Contract"], ["startDate", "Start date"],
  ["supervisorName", "Supervisor"], ["sessionDate", "Session date"],
];

/** The clinical cases and the buttons. It holds what is typed, so it is made anew only for another form. */
function ClinicalCases({ sessionId, clinicianId, form, onSaved }: { sessionId: string; clinicianId: string; form: any; onSaved: (form: any) => void }) {
  const [clinicalCases, setClinicalCases] = useState<string>(form.clinicalCases || "");
  const saveM = useTrainingChange((complete: boolean) => trainingService.saveForm(sessionId, { clinicalCases, ...(complete && { complete: true }) }), clinicianId);
  const save = (complete: boolean) =>
    attempt(saveM.mutateAsync(complete).then((answer) => { onSaved(answer.form); }), complete ? "Form completed" : "Form saved", "The form was not saved");
  const id = `cases_${sessionId}`;
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="block text-sm font-semibold text-slate-700">Clinical cases</label>
      <textarea id={id} rows={8} value={clinicalCases} onChange={(e) => setClinicalCases(e.target.value)} className="w-full rounded-xl border border-slate-300 p-3 text-sm text-slate-800 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200" />
      <p className="text-xs text-slate-600">This starts empty on every form: nothing is carried over from an earlier session.</p>
      <div className="flex flex-wrap gap-2">
        <Btn variant="ghost" disabled={saveM.isPending} onClick={() => save(false)}>Save</Btn>
        {!form.completedAt && <Btn disabled={saveM.isPending || !clinicalCases.trim()} onClick={() => save(true)}>Save and complete</Btn>}
      </div>
    </div>
  );
}

/** The monthly supervision form of a session (TRN 03). */
export default function SessionForm({ session, clinicianId, manage }: { session: any; clinicianId: string; manage: boolean }) {
  const [open, setOpen] = useState(false);
  const { data: form, error, keep } = useSessionForm(session._id, open && session.hasForm);
  const startM = useTrainingChange(() => trainingService.startForm(session._id), clinicianId);
  const start = async () => {
    if (await attempt(startM.mutateAsync().then((answer) => { keep(answer.form); }), "Form started", "The form could not be started")) setOpen(true);
  };

  return (
    <section aria-labelledby="session-form" className={cardCls}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="session-form" className="flex items-center gap-2 text-base font-bold text-slate-800"><FileText size={18} aria-hidden /> Supervision form</h2>
        {session.hasForm
          ? <Btn variant="outline" size="sm" onClick={() => setOpen(!open)}>{open ? "Close the form" : "Open the form"}</Btn>
          : manage && <Btn size="sm" onClick={start} disabled={startM.isPending}>Start the form</Btn>}
      </div>
      {!session.hasForm && (
        <p className="mt-2 text-sm text-slate-600">
          No form yet.{manage && " A new form has the clinician's details filled in. Starting it moves the competencies achieved in an earlier session to \"Reviewed previously\"."}
        </p>
      )}
      {session.formCompletedAt && <p className="mt-2 text-sm font-semibold text-green-700">Completed {fmtTimestamp(session.formCompletedAt)}</p>}
      {open && error && <div className="mt-3"><Problem error={error} /></div>}
      {open && session.hasForm && !form && !error && <p className="mt-3 text-sm text-slate-600">Loading…</p>}
      {open && form && (
        <div className="mt-4 space-y-4">
          <dl className="grid grid-cols-1 gap-3 rounded-xl bg-slate-50 p-4 sm:grid-cols-2 lg:grid-cols-4">
            {DETAILS.map(([key, label]) => (
              <div key={key} className="min-w-0">
                <dt className="text-xs font-semibold text-slate-600">{label}</dt>
                <dd className="break-words text-sm font-semibold text-slate-800">{key.endsWith("Date") ? fmtDate(form.clinician[key]) : form.clinician[key] || "—"}</dd>
              </div>
            ))}
          </dl>
          {manage ? <ClinicalCases sessionId={session._id} clinicianId={clinicianId} form={form} onSaved={keep} /> : (
            <div>
              <h3 className="text-sm font-semibold text-slate-700">Clinical cases</h3>
              <p className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-700">{form.clinicalCases || "None written"}</p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
