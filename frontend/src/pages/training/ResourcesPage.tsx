/** ResourcesPage.tsx: the library of SOPs, clinical guides and training materials, for all staff and clinicians (TRN 07). */
import { useId, useState } from "react";
import { Check, FileText, FolderOpen, Plus, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { ModalShell } from "../../components/ui/ModalShell";
import { LoadingFallback } from "../../components/ui/Spinner";
import { attempt, cardCls, Choose, emailedText, FileInput, openFile, PageHead, Problem, TextInput, UploadButton, useAddressValues } from "../../components/training/parts";
import { trainingAccess } from "../../config/training";
import { useConfirm } from "../../contexts/ConfirmContext";
import { useAuth } from "../../context/AuthContext";
import { useResources, useTrainingChange } from "../../hooks/useTraining";
import { uploadProblem } from "../../lib/complianceDocuments";
import { fmtTimestamp } from "../../lib/formatters";
import { byCategory } from "../../lib/training";
import { trainingService } from "../../services/api";
import { Btn, Spinner } from "../super-admin/Clinician-Management/panels/shared";

const fileLinkCls = "inline-flex min-h-11 items-center gap-1.5 break-all text-left text-sm font-semibold text-blue-700 hover:underline sm:min-h-0";

function ResourceForm({ resource, categories, onClose }: { resource: any; categories: string[]; onClose: () => void }) {
  const [title, setTitle] = useState<string>(resource.title ?? "");
  const [category, setCategory] = useState<string>(resource.category ?? "");
  const [file, setFile] = useState<File | null>(null);
  const listId = useId();
  const saveM = useTrainingChange(() => {
    const data = { title: title.trim(), category: category.trim() };
    return resource._id ? trainingService.updateResource(resource._id, data) : trainingService.createResource(file!, data);
  });
  const save = async () => {
    const problem = resource._id ? null : uploadProblem(file, "", false);
    if (problem) { toast.error(problem); return; }
    if (await attempt(saveM.mutateAsync(), resource._id ? "Resource changed" : emailedText("Resource added"), "The resource was not saved")) onClose();
  };
  return (
    <ModalShell title={resource._id ? "Change the resource" : "New resource"} onClose={onClose} footer={
      <>
        <Btn variant="ghost" onClick={onClose} cls="flex-1">Cancel</Btn>
        <Btn onClick={save} disabled={saveM.isPending || !title.trim() || !category.trim() || (!resource._id && !file)} cls="flex-1">{saveM.isPending ? <Spinner /> : <Check size={14} />} Save</Btn>
      </>
    }>
      <TextInput label="Title" value={title} onChange={setTitle} maxLength={500} required />
      <TextInput label="Category" value={category} onChange={setCategory} maxLength={255} list={listId} placeholder="Choose one or type a new one" required />
      <datalist id={listId}>{categories.map((c) => <option key={c} value={c} />)}</datalist>
      {!resource._id && <FileInput label="File" onChange={setFile} required />}
      {!resource._id && <p className="text-xs text-slate-600">Every clinician gets an email about a new resource.</p>}
    </ModalShell>
  );
}

function Resource({ resource, manage, remove, onEdit }: { resource: any; manage: boolean; remove: boolean; onEdit: () => void }) {
  const confirm = useConfirm();
  const [current, ...earlier] = resource.versions;
  const replaceM = useTrainingChange((file: File) => trainingService.replaceResource(resource._id, file));
  const deleteM = useTrainingChange(() => trainingService.deleteResource(resource._id));
  const replace = (file: File) => {
    const problem = uploadProblem(file, "", false);
    if (problem) toast.error(problem);
    else attempt(replaceM.mutateAsync(file), "New version saved. The earlier ones are kept.", "The file was not replaced");
  };
  const destroy = async () => {
    if (await confirm({ title: `Delete "${resource.title}"?`, description: "All its versions go with it. This cannot be undone.", confirmText: "Delete" })) attempt(deleteM.mutateAsync(), "Resource deleted", "The resource was not deleted");
  };
  return (
    <li className="flex flex-wrap items-start justify-between gap-3 py-4 first:pt-0 last:pb-0">
      <div className="min-w-0 flex-1 basis-64">
        <h3 className="break-words text-sm font-bold text-slate-800">{resource.title}</h3>
        <button type="button" className={fileLinkCls} onClick={() => openFile(trainingService.openResource(resource._id))}>
          <FileText size={14} className="shrink-0" aria-hidden /> {current.fileName}
        </button>
        <p className="text-xs text-slate-600">Version {current.version}, {fmtTimestamp(current.uploadedAt)}</p>
        {earlier.length > 0 && (
          <details className="mt-1 text-sm">
            <summary className="inline-flex min-h-11 cursor-pointer items-center text-xs font-semibold text-slate-700 sm:min-h-0">Earlier versions ({earlier.length})</summary>
            <ul>
              {earlier.map((v: any) => (
                <li key={v.version}><button type="button" className={fileLinkCls} onClick={() => openFile(trainingService.openResource(resource._id, v.version))}>Version {v.version}: {v.fileName}</button></li>
              ))}
            </ul>
          </details>
        )}
      </div>
      {manage && (
        <div className="flex flex-wrap gap-1.5">
          <UploadButton onFile={replace} disabled={replaceM.isPending}><Upload size={12} aria-hidden /> {replaceM.isPending ? "Uploading…" : "Replace"}<span className="sr-only"> the file of {resource.title}</span></UploadButton>
          <Btn size="sm" variant="ghost" onClick={onEdit}>Edit<span className="sr-only"> {resource.title}</span></Btn>
          {remove && <Btn size="sm" variant="danger" disabled={deleteM.isPending} onClick={destroy}><Trash2 size={12} aria-hidden /><span className="sr-only">Delete {resource.title}</span></Btn>}
        </div>
      )}
    </li>
  );
}

export default function ResourcesPage() {
  const { user } = useAuth();
  const access = trainingAccess(user?.role);
  const [value, change] = useAddressValues();
  const { data = [], isLoading, error } = useResources();
  const [editing, setEditing] = useState<any>(null);
  const all = byCategory(data);
  const search = value("search").trim().toLowerCase();
  const shown = byCategory(data.filter((r) => (!value("category") || r.category.toLowerCase() === value("category").toLowerCase()) && (!search || r.title.toLowerCase().includes(search))));
  const categories = all.map((g) => g.category);
  return (
    <div className="space-y-5">
      <PageHead icon={FolderOpen} title="Resources" intro="SOPs, clinical guides and training materials.">
        {access.manage && <Btn onClick={() => setEditing({})}><Plus size={14} aria-hidden /> New resource</Btn>}
      </PageHead>
      {error ? <Problem error={error} /> : isLoading ? <LoadingFallback text="Loading the library…" /> : (
        <>
          <div className={`${cardCls} grid grid-cols-1 gap-3 sm:grid-cols-2`}>
            <TextInput label="Title" type="search" value={value("search")} onChange={(next) => change({ search: next })} placeholder="Search by title" maxLength={255} />
            <Choose label="Category" value={value("category")} onChange={(category) => change({ category })} options={categories.map((c): [string, string] => [c, c])} all="All categories" />
          </div>
          {shown.length === 0 && <p className={`${cardCls} text-sm text-slate-600`}>{data.length ? "No resources match." : "The library is empty."}</p>}
          {shown.map(({ category, resources }) => (
            <section key={category} aria-label={category} className={cardCls}>
              <h2 className="mb-3 text-base font-bold text-slate-800">{category}</h2>
              <ul className="divide-y divide-slate-100">
                {resources.map((r) => <Resource key={r._id} resource={r} manage={access.manage} remove={access.remove} onEdit={() => setEditing(r)} />)}
              </ul>
            </section>
          ))}
        </>
      )}
      {editing && <ResourceForm resource={editing} categories={categories} onClose={() => setEditing(null)} />}
    </div>
  );
}
