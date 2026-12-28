/** ClinicianMhraPage.tsx: the MHRA alerts that were sent to this clinician, to read and acknowledge (TRN 06, TRN 13). */
import { AlertOctagon, CheckCircle2, FileText } from "lucide-react";
import { attempt, cardCls, openFile, PageHead, Problem } from "../../components/training/parts";
import { Button } from "../../components/ui/Button";
import { LoadingFallback } from "../../components/ui/Spinner";
import { useAlerts, useTrainingChange } from "../../hooks/useTraining";
import { fmtDate, fmtTimestamp } from "../../lib/formatters";
import { trainingService } from "../../services/api";

export default function ClinicianMhraPage() {
  const { data = [], isLoading, error } = useAlerts();
  const acknowledgeM = useTrainingChange((id: string) => trainingService.acknowledge(id));
  if (isLoading) return <LoadingFallback text="Loading alerts…" />;
  const waiting = data.filter((a) => !a.acknowledgedAt);
  const row = (a: any) => (
    <li key={a._id} className={cardCls}>
      <h3 className="break-words font-semibold text-slate-800">{a.title}</h3>
      <p className="text-sm text-slate-600">Alert of {fmtDate(a.alertDate)}, sent to you {fmtTimestamp(a.circulatedAt)}</p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => openFile(trainingService.openAlert(a._id))}><FileText size={14} aria-hidden /> Read the alert<span className="sr-only">: {a.title}</span></Button>
        {a.acknowledgedAt ? (
          <p className="inline-flex items-center gap-1.5 text-sm font-semibold text-green-700"><CheckCircle2 size={16} aria-hidden /> Acknowledged {fmtTimestamp(a.acknowledgedAt)}</p>
        ) : (
          <Button size="sm" disabled={acknowledgeM.isPending} onClick={() => attempt(acknowledgeM.mutateAsync(a._id), "Alert acknowledged", "The alert was not acknowledged. Please try again.")}>
            I have read and acknowledge it<span className="sr-only">: {a.title}</span>
          </Button>
        )}
      </div>
    </li>
  );
  return (
    <div className="space-y-5 pb-12">
      <PageHead icon={AlertOctagon} title="MHRA Alerts" intro="Read each alert and acknowledge it. Your acknowledgement is recorded with the time." />
      {error ? <Problem error={error} /> : (
        <>
          <section aria-labelledby="to-acknowledge" className="space-y-3">
            <h2 id="to-acknowledge" className="text-base font-bold text-slate-800">To acknowledge ({waiting.length})</h2>
            {waiting.length ? <ul className="space-y-3">{waiting.map(row)}</ul> : <p className="text-sm text-slate-600">There is nothing to acknowledge.</p>}
          </section>
          {data.length > waiting.length && (
            <section aria-labelledby="acknowledged" className="space-y-3">
              <h2 id="acknowledged" className="text-base font-bold text-slate-800">Acknowledged</h2>
              <ul className="space-y-3">{data.filter((a) => a.acknowledgedAt).map(row)}</ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
