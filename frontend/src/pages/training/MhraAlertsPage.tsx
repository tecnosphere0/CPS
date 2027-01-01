/** MhraAlertsPage.tsx: the MHRA alerts, how many clinicians have acknowledged each, and who has not (TRN 06). */
import { useState } from "react";
import { AlertOctagon, Check, FileText, Plus, Trash2 } from "lucide-react";
import { ComplianceBar } from "../../components/compliance/ComplianceBar";
import DataTable, { type ColumnDef } from "../../components/ui/DataTable";
import { ModalShell } from "../../components/ui/ModalShell";
import { attempt, emailedText, FileInput, openFile, PageHead, Problem, TextInput } from "../../components/training/parts";
import { trainingAccess } from "../../config/training";
import { useConfirm } from "../../contexts/ConfirmContext";
import { useAuth } from "../../context/AuthContext";
import { useAcknowledgements, useAlerts, useTrainingChange } from "../../hooks/useTraining";
import { uploadProblem } from "../../lib/complianceDocuments";
import { fmtDate, fmtTimestamp } from "../../lib/formatters";
import { trainingService } from "../../services/api";
import { toast } from "sonner";
import { Btn, Spinner } from "../super-admin/Clinician-Management/panels/shared";

/** A new alert, or a correction of the title or date of one that was sent. */
function AlertForm({ alert, onClose }: { alert: any; onClose: () => void }) {
  const [title, setTitle] = useState<string>(alert.title ?? "");
  const [alertDate, setAlertDate] = useState<string>(alert.alertDate ?? "");
  const [file, setFile] = useState<File | null>(null);
  const saveM = useTrainingChange(() => {
    const data = { title: title.trim(), alertDate };
    return alert._id ? trainingService.updateAlert(alert._id, data) : trainingService.createAlert(file!, data);
  });
  const save = async () => {
    const problem = alert._id ? null : uploadProblem(file, "", false);
    if (problem) { toast.error(problem); return; }
    if (await attempt(saveM.mutateAsync(), alert._id ? "Alert changed" : emailedText("Alert sent"), "The alert was not saved")) onClose();
  };
  return (
    <ModalShell title={alert._id ? "Change the alert" : "New MHRA alert"} onClose={onClose} footer={
      <>
        <Btn variant="ghost" onClick={onClose} cls="flex-1">Cancel</Btn>
        <Btn onClick={save} disabled={saveM.isPending || !title.trim() || !alertDate || (!alert._id && !file)} cls="flex-1">{saveM.isPending ? <Spinner /> : <Check size={14} />} {alert._id ? "Save" : "Send to every clinician"}</Btn>
      </>
    }>
      <TextInput label="Title" value={title} onChange={setTitle} maxLength={500} required />
      <TextInput label="Date of the alert" type="date" value={alertDate} onChange={setAlertDate} required />
      {!alert._id && <FileInput label="Document" onChange={setFile} required />}
      {!alert._id && <p className="text-xs text-slate-600">Every current clinician gets it by email and in the platform, and is asked to acknowledge it.</p>}
    </ModalShell>
  );
}

function Acknowledgements({ alert, onClose }: { alert: any; onClose: () => void }) {
  const { data = [], isLoading, error } = useAcknowledgements(alert._id);
  const columns: ColumnDef[] = [
    { id: "name", header: "Clinician", render: (a) => <span className="font-semibold text-slate-800">{a.clinicianName}</span> },
    { id: "at", header: "Acknowledged", render: (a) => (a.acknowledgedAt ? fmtTimestamp(a.acknowledgedAt) : <span className="font-semibold text-red-700">Not yet</span>) },
  ];
  return (
    <ModalShell title={`Who has acknowledged: ${alert.title}`} onClose={onClose} wide>
      {error ? <Problem error={error} /> : <DataTable columns={columns} data={data} rowKey="clinicianId" loading={isLoading} emptyTitle="This alert was sent to nobody" />}
    </ModalShell>
  );
}

export default function MhraAlertsPage() {
  const { user } = useAuth();
  const access = trainingAccess(user?.role);
  const confirm = useConfirm();
  const { data, isLoading, error } = useAlerts();
  const [editing, setEditing] = useState<any>(null);
  const [shown, setShown] = useState<any>(null);
  const deleteM = useTrainingChange((id: string) => trainingService.deleteAlert(id));
  const remove = async (alert: any) => {
    if (await confirm({ title: `Delete the alert "${alert.title}"?`, description: "Its document and the acknowledgements of the clinicians go with it. This cannot be undone.", confirmText: "Delete" }))
      attempt(deleteM.mutateAsync(alert._id), "Alert deleted", "The alert was not deleted");
  };

  const columns: ColumnDef[] = [
    { id: "title", header: "Alert", cellClassName: "max-w-md px-5 py-4", render: (a) => (
      <button type="button" onClick={() => openFile(trainingService.openAlert(a._id))} className="inline-flex min-h-11 items-center gap-1.5 break-words text-left font-semibold text-blue-700 hover:underline sm:min-h-0">
        <FileText size={14} className="shrink-0" aria-hidden /> {a.title}
      </button>
    ) },
    { id: "date", header: "Date", render: (a) => <span className="whitespace-nowrap">{fmtDate(a.alertDate)}</span> },
    { id: "sent", header: "Sent to", render: (a) => `${a.sentTo} ${a.sentTo === 1 ? "clinician" : "clinicians"}` },
    { id: "acknowledged", header: "Acknowledged", cellClassName: "w-56 px-5 py-4", render: (a) => (a.sentTo ? (
      <span className="block"><ComplianceBar percentage={Number(a.acknowledgedPct)} label={`Acknowledged: ${a.title}`} /><span className="text-xs text-slate-600">{a.acknowledged} of {a.sentTo}</span></span>
    ) : "—") },
    ...(access.manage ? [{ id: "actions", header: <span className="sr-only">Actions</span>, mobileLabel: "Actions", render: (a: any) => (
      <span className="flex flex-wrap gap-1.5">
        <Btn size="sm" variant="ghost" onClick={() => setShown(a)}>Who<span className="sr-only"> has acknowledged {a.title}</span></Btn>
        <Btn size="sm" variant="ghost" onClick={() => setEditing(a)}>Edit<span className="sr-only"> {a.title}</span></Btn>
        {access.remove && <Btn size="sm" variant="danger" disabled={deleteM.isPending} onClick={() => remove(a)}><Trash2 size={12} aria-hidden /><span className="sr-only">Delete {a.title}</span></Btn>}
      </span>
    ) }] : []),
  ];
  return (
    <div className="space-y-5">
      <PageHead icon={AlertOctagon} title="MHRA Alerts" intro="Each alert goes to every current clinician, who acknowledges it here.">
        {access.manage && <Btn onClick={() => setEditing({})}><Plus size={14} aria-hidden /> New alert</Btn>}
      </PageHead>
      {error ? <Problem error={error} /> : <DataTable columns={columns} data={data} rowKey="_id" loading={isLoading} initialPageSize={20} emptyTitle="No MHRA alerts yet" />}
      {editing && <AlertForm alert={editing} onClose={() => setEditing(null)} />}
      {shown && <Acknowledgements alert={shown} onClose={() => setShown(null)} />}
    </div>
  );
}
