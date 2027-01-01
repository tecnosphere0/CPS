import { useState } from "react";
import { Award, Check } from "lucide-react";
import DataTable, { type ColumnDef } from "../ui/DataTable";
import { ModalShell } from "../ui/ModalShell";
import { COMPETENCY_STATUSES, competencyLabel } from "../../config/training";
import { useFramework, useTrainingChange } from "../../hooks/useTraining";
import { fmtDate, fmtTimestamp } from "../../lib/formatters";
import { trainingService } from "../../services/api";
import { Btn, FormField } from "../../pages/super-admin/Clinician-Management/panels/shared";
import { attempt, cardCls, Problem } from "./parts";

const TONE: Record<string, string> = {
  not_yet: "border-slate-300 bg-slate-50 text-slate-700", achieved_this_session: "border-green-300 bg-green-50 text-green-800", reviewed_previously: "border-blue-300 bg-blue-50 text-blue-800",
};
export const CompetencyStatus = ({ status }: { status: string }) => (
  <span className={`inline-flex rounded-lg border px-2 py-1 text-xs font-semibold ${TONE[status] ?? TONE.not_yet}`}>{competencyLabel(status)}</span>
);

/** Where the self-assessment of a new starter stands. */
export const frameworkText = (request: any): string => {
  if (!request) return "No self-assessment was asked for.";
  if (request.reviewedAt) return `Self-assessment reviewed ${fmtTimestamp(request.reviewedAt)}.`;
  if (request.submittedAt) return `Self-assessment submitted ${fmtTimestamp(request.submittedAt)}, waiting for a review.`;
  return `Self-assessment asked for on ${fmtDate(request.requestedOn)}, not submitted yet.`;
};

/** A clinician's status for each competency (TRN 04). In a session a competency is achieved with one click. */
export default function ClinicianCompetencies({ clinicianId, manage, session }: { clinicianId: string; manage: boolean; session?: any }) {
  const { data, isLoading, error } = useFramework(clinicianId);
  const [editing, setEditing] = useState<any>(null);
  const setM = useTrainingChange(({ competencyId, ...change }: any) => trainingService.setCompetency(clinicianId, competencyId, change));
  const askM = useTrainingChange(() => trainingService.requestFramework(clinicianId));
  const reviewM = useTrainingChange(() => trainingService.reviewFramework(clinicianId));
  if (error) return <Problem error={error} />;

  const request = data?.frameworkRequest;
  const achieve = (c: any) => attempt(
    setM.mutateAsync({ competencyId: c.competencyId, status: "achieved_this_session", dateDemonstrated: session.scheduledDate, sessionId: session._id }), `${c.name}: achieved`, "The competency was not saved");
  const saveEdit = async () => {
    const { competencyId, name, status, dateDemonstrated } = editing;
    if (await attempt(setM.mutateAsync({ competencyId, status, dateDemonstrated: status === "not_yet" ? null : dateDemonstrated }), `${name}: ${competencyLabel(status)}`, "The competency was not saved")) setEditing(null);
  };

  const columns: ColumnDef[] = [
    { id: "name", header: "Competency", render: (c) => <span className="font-semibold text-slate-800">{c.name}{!c.active && <span className="font-normal text-slate-600"> (inactive)</span>}</span> },
    { id: "group", header: "Group", render: (c) => c.group || "—" },
    { id: "status", header: "Status", render: (c) => <CompetencyStatus status={c.status} /> },
    { id: "date", header: "Demonstrated", render: (c) => fmtDate(c.dateDemonstrated) },
    { id: "self", header: "Self-assessment", cellClassName: "max-w-xs px-5 py-4", render: (c) => <span className="whitespace-pre-wrap break-words">{c.selfAssessment || "—"}</span> },
    ...(manage ? [{
      id: "actions", header: <span className="sr-only">Actions</span>, mobileLabel: "Actions",
      render: (c: any) => (
        <div className="flex flex-wrap gap-1.5">
          {session?.scheduledDate && c.active && !(c.status === "achieved_this_session" && c.sessionId === session._id) && (
            <Btn size="sm" variant="success" disabled={setM.isPending} onClick={() => achieve(c)}>Achieved<span className="sr-only"> in this session: {c.name}</span></Btn>
          )}
          <Btn size="sm" variant="ghost" onClick={() => setEditing({ ...c, dateDemonstrated: c.dateDemonstrated || session?.scheduledDate || "" })}>Change<span className="sr-only"> the status of {c.name}</span></Btn>
        </div>
      ),
    }] : []),
  ];

  return (
    <section aria-labelledby="competencies" className={`${cardCls} space-y-3`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="competencies" className="flex items-center gap-2 text-base font-bold text-slate-800"><Award size={18} aria-hidden /> Competencies</h2>
        {manage && data && (
          <div className="flex flex-wrap gap-2">
            {(!request || request.submittedAt) && (
              <Btn size="sm" variant="ghost" disabled={askM.isPending} onClick={() => attempt(askM.mutateAsync(), "Self-assessment asked for", "The self-assessment could not be asked for")}>Ask for a self-assessment</Btn>
            )}
            {request?.submittedAt && !request.reviewedAt && (
              <Btn size="sm" disabled={reviewM.isPending} onClick={() => attempt(reviewM.mutateAsync(), "Self-assessment reviewed", "The review was not saved")}>Mark as reviewed</Btn>
            )}
          </div>
        )}
      </div>
      {data && <p className="text-sm text-slate-600">{frameworkText(request)}</p>}
      <DataTable columns={columns} data={data?.competencies} rowKey="competencyId" loading={isLoading} initialPageSize={20} emptyTitle="The competency list is empty" />

      {editing && (
        <ModalShell title={editing.name} onClose={() => setEditing(null)} footer={
          <>
            <Btn variant="ghost" onClick={() => setEditing(null)} cls="flex-1">Cancel</Btn>
            <Btn onClick={saveEdit} disabled={setM.isPending || !editing.status || (editing.status !== "not_yet" && !editing.dateDemonstrated)} cls="flex-1"><Check size={14} /> Save</Btn>
          </>
        }>
          <FormField label="Status" value={editing.status} onChange={(status) => setEditing({ ...editing, status })} options={COMPETENCY_STATUSES} required />
          {editing.status !== "not_yet" && (
            <FormField label="Date demonstrated" type="date" value={editing.dateDemonstrated} onChange={(dateDemonstrated) => setEditing({ ...editing, dateDemonstrated })} required />
          )}
        </ModalShell>
      )}
    </section>
  );
}
