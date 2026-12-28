/** CompetencyFrameworkPage.tsx: the master list of competencies (TRN 04). A clinician's status for each is on their Supervision tab. */
import { useState } from "react";
import { Award, Check, Plus, Trash2 } from "lucide-react";
import DataTable, { type ColumnDef } from "../../components/ui/DataTable";
import { ModalShell } from "../../components/ui/ModalShell";
import { attempt, PageHead, Problem, TextInput } from "../../components/training/parts";
import { trainingAccess } from "../../config/training";
import { useConfirm } from "../../contexts/ConfirmContext";
import { useAuth } from "../../context/AuthContext";
import { useCompetencies, useTrainingChange } from "../../hooks/useTraining";
import { trainingService } from "../../services/api";
import { Btn, StatusBadge, ToggleRow } from "../super-admin/Clinician-Management/panels/shared";

interface Competency { _id?: string; name: string; group: string; active: boolean }

export default function CompetencyFrameworkPage() {
  const { user } = useAuth();
  const access = trainingAccess(user?.role);
  const confirm = useConfirm();
  const { data, isLoading, error } = useCompetencies();
  const [editing, setEditing] = useState<Competency | null>(null);
  const saveM = useTrainingChange((c: Competency) => trainingService.saveCompetency({ ...c, name: c.name.trim(), group: c.group.trim() }));
  const deleteM = useTrainingChange((id: string) => trainingService.deleteCompetency(id));
  const save = async () => {
    if (await attempt(saveM.mutateAsync(editing!), "Competency saved", "The competency was not saved")) setEditing(null);
  };
  const remove = async (c: any) => {
    if (await confirm({ title: `Delete "${c.name}"?`, description: "This works only while no clinician has a status for it. Otherwise make it inactive.", confirmText: "Delete" }))
      attempt(deleteM.mutateAsync(c._id), "Competency deleted", "The competency was not deleted");
  };
  const columns: ColumnDef[] = [
    { id: "name", header: "Competency", render: (c) => <span className="font-semibold text-slate-800">{c.name}</span> },
    { id: "group", header: "Group", render: (c) => c.group || "—" },
    { id: "active", header: "In use", render: (c) => (c.active ? <StatusBadge status="active" /> : <span className="text-slate-600">No</span>) },
    ...(access.manage ? [{ id: "actions", header: <span className="sr-only">Actions</span>, mobileLabel: "Actions", render: (c: any) => (
      <span className="flex flex-wrap gap-1.5">
        <Btn size="sm" variant="ghost" onClick={() => setEditing({ _id: c._id, name: c.name, group: c.group || "", active: c.active })}>Edit<span className="sr-only"> {c.name}</span></Btn>
        {access.remove && <Btn size="sm" variant="danger" disabled={deleteM.isPending} onClick={() => remove(c)}><Trash2 size={12} aria-hidden /><span className="sr-only">Delete {c.name}</span></Btn>}
      </span>
    ) }] : []),
  ];
  return (
    <div className="space-y-5">
      <PageHead icon={Award} title="Competency Framework" intro="The list that every clinician is assessed against. The status of one clinician is on their Supervision tab.">
        {access.manage && <Btn onClick={() => setEditing({ name: "", group: "", active: true })}><Plus size={14} aria-hidden /> New competency</Btn>}
      </PageHead>
      {error ? <Problem error={error} /> : <DataTable columns={columns} data={data} rowKey="_id" loading={isLoading} initialPageSize={20} emptyTitle="The list is empty" />}
      {editing && (
        <ModalShell title={editing._id ? "Change the competency" : "New competency"} onClose={() => setEditing(null)} footer={
          <>
            <Btn variant="ghost" onClick={() => setEditing(null)} cls="flex-1">Cancel</Btn>
            <Btn onClick={save} disabled={saveM.isPending || !editing.name.trim()} cls="flex-1"><Check size={14} /> Save</Btn>
          </>
        }>
          <TextInput label="Name" value={editing.name} onChange={(name) => setEditing({ ...editing, name })} maxLength={255} required />
          <TextInput label="Group" value={editing.group} onChange={(group) => setEditing({ ...editing, group })} maxLength={255} />
          <ToggleRow label="In use" checked={editing.active} onChange={(active) => setEditing({ ...editing, active })} />
        </ModalShell>
      )}
    </div>
  );
}
