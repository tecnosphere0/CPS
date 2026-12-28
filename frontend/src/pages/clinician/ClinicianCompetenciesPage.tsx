/** ClinicianCompetenciesPage.tsx: the clinician's own competencies, and the self-assessment when it is asked for (TRN 04, TRN 13). */
import { useState } from "react";
import { Award } from "lucide-react";
import { CompetencyStatus, frameworkText } from "../../components/training/ClinicianCompetencies";
import { attempt, cardCls, PageHead, Problem } from "../../components/training/parts";
import { Button } from "../../components/ui/Button";
import { LoadingFallback } from "../../components/ui/Spinner";
import { useConfirm } from "../../contexts/ConfirmContext";
import { useAuth } from "../../context/AuthContext";
import { useFramework, useTrainingChange } from "../../hooks/useTraining";
import { fmtDate } from "../../lib/formatters";
import { trainingService } from "../../services/api";

/** Holds what is typed, so a save does not replace it. */
function SelfAssessment({ clinicianId, competencies }: { clinicianId: string; competencies: any[] }) {
  const confirm = useConfirm();
  const [answers, setAnswers] = useState<Record<string, string>>(() => Object.fromEntries(competencies.map((c) => [c.competencyId, c.selfAssessment ?? ""])));
  const saveM = useTrainingChange((submit: boolean) =>
    trainingService.saveSelfAssessment(clinicianId, { answers: competencies.map((c) => ({ competencyId: c.competencyId, selfAssessment: answers[c.competencyId].trim() })), submit }));
  const save = async (submit: boolean) => {
    const empty = competencies.filter((c) => !answers[c.competencyId].trim()).length;
    if (submit && !(await confirm({
      title: "Submit your self-assessment?", description: `${empty ? `${empty} of ${competencies.length} competencies have no answer yet. ` : ""}After you submit it you cannot change it.`, confirmText: "Submit", destructive: false,
    }))) return;
    attempt(saveM.mutateAsync(submit), submit ? "Self-assessment submitted" : "Draft saved", "Your self-assessment was not saved. Please try again.");
  };
  return (
    <form className={`${cardCls} space-y-5`} onSubmit={(e) => { e.preventDefault(); save(true); }}>
      <h2 className="text-base font-bold text-slate-800">My self-assessment</h2>
      {competencies.map((c) => (
        <div key={c.competencyId}>
          <label htmlFor={c.competencyId} className="block text-sm font-semibold text-slate-800">{c.name}{c.group && <span className="font-normal text-slate-600"> ({c.group})</span>}</label>
          <textarea id={c.competencyId} rows={2} maxLength={2000} value={answers[c.competencyId]} onChange={(e) => setAnswers({ ...answers, [c.competencyId]: e.target.value })}
            className="mt-1 w-full rounded-xl border border-slate-300 p-3 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200" />
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={saveM.isPending} onClick={() => save(false)}>Save draft</Button>
        <Button type="submit" disabled={saveM.isPending}>Submit</Button>
      </div>
    </form>
  );
}

export default function ClinicianCompetenciesPage() {
  const { user } = useAuth();
  const clinicianId = user?.clinicianId as string | undefined;
  const { data, isLoading, error } = useFramework(clinicianId);
  if (!clinicianId) return <p className="text-sm text-slate-600">No clinician profile linked. Contact admin to link your login.</p>;
  if (isLoading) return <LoadingFallback text="Loading competencies…" />;
  const request = data?.frameworkRequest;
  const competencies: any[] = data?.competencies ?? [];
  const active = competencies.filter((c) => c.active);
  return (
    <div className="space-y-5 pb-12">
      <PageHead icon={Award} title="My Competencies" intro="Your supervisor records the status of each competency." />
      {error ? <Problem error={error} /> : (
        <>
          {request && <p className="text-sm text-slate-700">{frameworkText(request)}</p>}
          {request && !request.submittedAt && active.length > 0 && <SelfAssessment key={request._id} clinicianId={clinicianId} competencies={active} />}
          {competencies.length === 0 ? <p className="text-sm text-slate-600">There are no competencies in the list yet.</p> : (
            <ul className={`${cardCls} divide-y divide-slate-100`}>
              {competencies.map((c) => (
                <li key={c.competencyId} className="flex flex-wrap items-center justify-between gap-2 py-3 first:pt-0 last:pb-0">
                  <span className="min-w-0"><span className="block break-words text-sm font-semibold text-slate-800">{c.name}</span>
                    <span className="text-xs text-slate-600">{[c.group, c.dateDemonstrated && `demonstrated ${fmtDate(c.dateDemonstrated)}`].filter(Boolean).join(" · ")}</span></span>
                  <CompetencyStatus status={c.status} />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
