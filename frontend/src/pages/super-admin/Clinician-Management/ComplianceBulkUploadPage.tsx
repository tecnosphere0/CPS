/**
 * ComplianceBulkUploadPage.tsx: many compliance documents in one upload (CMP 03), and the imported documents
 * whose file is still to be collected (CMP 12). For super_admin and compliance_training.
 */
import { useId, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { AlertCircle, ArrowLeft, Check, Eye, FileText, Search, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import DataTable from "../../../components/ui/DataTable";
import { useComplianceDocs } from "../../../hooks/useCompliance";
import {
  useComplianceChaseList, useComplianceClinicians, usePreviewBulkUpload, useSaveBulkUpload, type ChasedDocument,
} from "../../../hooks/useClinicianCompliance";
import { addFiles, BULK_FILE_HINT, draftProblem, newDraft, type BulkDraft, type CatalogueEntry, type PlannedRow } from "../../../lib/complianceBulk";
import { COMPLIANCE_ACCEPT } from "../../../lib/complianceDocuments";
import { fmtDate } from "../../../lib/formatters";
import { Btn, Spinner, StatusBadge } from "./panels/shared";

const inputCls =
  "w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-800 transition-all focus:border-blue-400 focus:bg-white focus:outline-none disabled:opacity-60";

const Field = ({ label, children }: { label: string; children: (id: string) => ReactNode }) => {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-500">{label}</label>
      {children(id)}
    </div>
  );
};

const Problem = ({ children }: { children: ReactNode }) => (
  <p role="alert" className="mt-2 flex items-start gap-1.5 text-xs font-semibold text-red-600">
    <AlertCircle size={14} className="mt-px shrink-0" /> {children}
  </p>
);

const message = (err: any, otherwise: string): string => err?.response?.data?.message || otherwise;

interface DraftRowProps {
  draft: BulkDraft;
  clinicians: any[];
  catalogue: CatalogueEntry[];
  problem: string | null;
  onChange: (change: Partial<BulkDraft>) => void;
  onRemove: () => void;
}

function DraftRow({ draft, clinicians, catalogue, problem, onChange, onRemove }: DraftRowProps) {
  const entry = catalogue.find((e) => e._id === draft.catalogueId);
  const training = entry?.category === "training";
  return (
    <li className="p-4">
      <div className="mb-3 flex items-center justify-between gap-3">
        <p className="flex min-w-0 items-center gap-2 text-sm font-semibold text-slate-800">
          <FileText size={15} className="shrink-0 text-slate-400" />
          <span className="break-all">{draft.file.name}</span>
        </p>
        <Btn variant="ghost" size="sm" onClick={onRemove}><Trash2 size={13} /> Remove</Btn>
      </div>
      <div className={`grid gap-3 sm:grid-cols-2 ${training ? "lg:grid-cols-4" : "lg:grid-cols-3"}`}>
        <Field label="Clinician">
          {(id) => (
            <select id={id} value={draft.clinicianId} onChange={(e) => onChange({ clinicianId: e.target.value })} className={inputCls}>
              <option value="">Choose…</option>
              {clinicians.map((c) => <option key={c._id} value={c._id}>{[c.fullName, c.clinicianType, c.opsLeadName].filter(Boolean).join(" · ")}</option>)}
            </select>
          )}
        </Field>
        <Field label="Document type">
          {(id) => (
            <select id={id} value={draft.catalogueId} onChange={(e) => onChange({ catalogueId: e.target.value })} className={inputCls}>
              <option value="">Choose…</option>
              {catalogue.map((e) => <option key={e._id} value={e._id}>{e.name}</option>)}
            </select>
          )}
        </Field>
        {training && (
          <Field label="Certificate name">
            {(id) => (
              <input id={id} value={draft.certificateName} maxLength={200} placeholder="e.g. Fire safety"
                onChange={(e) => onChange({ certificateName: e.target.value })} className={inputCls} />
            )}
          </Field>
        )}
        <Field label="Expiry date">
          {(id) => entry?.expirable === false
            ? <p id={id} className="py-2.5 text-sm text-slate-500">Does not expire</p>
            : <input id={id} type="date" value={draft.expiryDate} onChange={(e) => onChange({ expiryDate: e.target.value })} className={inputCls} />}
        </Field>
      </div>
      {problem && <Problem>{problem}</Problem>}
    </li>
  );
}

const PreviewRow = ({ row }: { row: PlannedRow }) => (
  <li className={`p-4 ${row.problem ? "bg-red-50/50" : ""}`}>
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <p className="text-sm font-semibold text-slate-800">
          {row.clinicianName || "Unknown clinician"} · {row.document || "Unknown document"}{row.certificateName && `: ${row.certificateName}`}
        </p>
        <p className="mt-0.5 break-all text-xs text-slate-500">
          {row.expiryDate ? `Expires ${fmtDate(row.expiryDate)}` : "No expiry date"} · {row.fileName}
        </p>
      </div>
      {!row.problem && <StatusBadge status={row.status} />}
    </div>
    {row.problem && <Problem>{row.problem}</Problem>}
    {row.notes.map((note) => <p key={note} className="mt-1.5 text-xs text-amber-700">{note}</p>)}
  </li>
);

function ChaseList({ onAttach }: { onAttach: (doc: ChasedDocument, file: File) => void }) {
  const { data = [], isLoading, error } = useComplianceChaseList();
  const [search, setSearch] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const chosen = useRef<ChasedDocument | null>(null);
  const wanted = search.trim().toLowerCase();
  const shown = data.filter((d) => [d.clinicianName, d.document, d.opsLeadName].some((v) => v.toLowerCase().includes(wanted)));

  const columns = [
    {
      header: "Clinician", id: "clinician",
      render: (d: ChasedDocument) => (
        <Link to={`/dashboard/clinicians/${d.clinicianId}?tab=compliance`} className="font-medium text-blue-600 hover:underline">{d.clinicianName}</Link>
      ),
    },
    { header: "Type", id: "type", render: (d: ChasedDocument) => d.clinicianType || "—" },
    { header: "Document", id: "document", render: (d: ChasedDocument) => d.document },
    { header: "Expiry", id: "expiry", render: (d: ChasedDocument) => (d.expiryDate ? fmtDate(d.expiryDate) : "No expiry date") },
    { header: "Status", id: "status", render: (d: ChasedDocument) => <StatusBadge status={d.status} /> },
    { header: "Ops manager", id: "ops", render: (d: ChasedDocument) => d.opsLeadName || "—" },
    {
      header: "", id: "attach", mobileLabel: "File",
      render: (d: ChasedDocument) => (
        <Btn variant="outline" size="sm" onClick={() => { chosen.current = d; input.current?.click(); }}><Upload size={12} /> Attach file</Btn>
      ),
    },
  ];

  if (error) return <Problem>{message(error, "The list could not be loaded. Please try again.")}</Problem>;
  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-600">
        These documents were imported from the trackers without a file. They count as compliant until they expire; attach each file as it is collected.
      </p>
      <div className="relative">
        <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
        <input value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search the list" placeholder="Search clinician, document or ops manager…"
          className={`${inputCls} pl-9`} />
      </div>
      <input ref={input} type="file" accept={COMPLIANCE_ACCEPT} className="hidden" aria-label="File to attach"
        onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file && chosen.current) onAttach(chosen.current, file); }} />
      <DataTable columns={columns} data={shown} rowKey="docId" loading={isLoading} loadingText="Loading the list…"
        emptyTitle={wanted ? "Nothing matches your search" : "Every document has a file on record"} initialPageSize={20} />
    </div>
  );
}

export default function ComplianceBulkUploadPage() {
  const { data: clinicians = [], error: cliniciansError } = useComplianceClinicians();
  const { data: catalogueData, error: catalogueError } = useComplianceDocs();
  const { data: chased = [] } = useComplianceChaseList();
  const previewM = usePreviewBulkUpload();
  const saveM = useSaveBulkUpload();

  const [tab, setTab] = useState<"upload" | "chase">("upload");
  const [drafts, setDrafts] = useState<BulkDraft[]>([]);
  const [showProblems, setShowProblems] = useState(false);
  const [planned, setPlanned] = useState<PlannedRow[] | null>(null); // the preview; null while the rows are edited
  const [serverProblems, setServerProblems] = useState<Record<string, string>>({}); // by row, until it is changed
  const input = useRef<HTMLInputElement>(null);

  const catalogue: CatalogueEntry[] = (catalogueData?.docs || []).filter((d: CatalogueEntry) => d.active !== false);
  const entryOf = (draft: BulkDraft) => catalogue.find((e) => e._id === draft.catalogueId);
  const loadError = cliniciansError || catalogueError;

  const add = (files: File[]) => {
    const result = addFiles(drafts, files);
    setDrafts(result.drafts);
    if (result.refused.length) toast.error(result.refused.join("\n"), { duration: 8000 });
  };

  const attach = (doc: ChasedDocument, file: File) => {
    const { drafts: [added], refused } = addFiles([], [file]);
    if (!added) { toast.error(refused[0]); return; }
    setDrafts([...drafts, newDraft(file, { clinicianId: doc.clinicianId, catalogueId: doc.catalogueId, expiryDate: doc.expiryDate ?? "" })]);
    setPlanned(null);
    setTab("upload");
  };

  const change = (key: string, values: Partial<BulkDraft>) => {
    setDrafts((all) => all.map((d) => (d.key === key ? { ...d, ...values } : d)));
    setServerProblems(({ [key]: _changed, ...others }) => others);
  };

  /** Shows the server's answer, and keeps its problems with their rows for when they are edited. */
  const show = (rows: PlannedRow[]) => {
    setPlanned(rows);
    setServerProblems(Object.fromEntries(rows.flatMap((r, i) => (r.problem ? [[drafts[i].key, r.problem]] : []))));
  };

  const preview = async () => {
    setShowProblems(true);
    if (drafts.some((d) => draftProblem(d, entryOf(d)))) { toast.error("Complete the rows that are marked"); return; }
    try {
      show((await previewM.mutateAsync(drafts)).rows);
    } catch (err) {
      toast.error(message(err, "The preview could not be made. Please try again."));
    }
  };

  const save = async () => {
    try {
      const { saved, clinicians: people } = await saveM.mutateAsync(drafts);
      toast.success(`${saved} approved document${saved === 1 ? "" : "s"} saved for ${people} clinician${people === 1 ? "" : "s"}`);
      setDrafts([]); setPlanned(null); setServerProblems({}); setShowProblems(false);
    } catch (err: any) {
      if (err?.response?.data?.rows) show(err.response.data.rows);
      toast.error(message(err, "Nothing was saved. Please try again."));
    }
  };

  const wrong = planned?.filter((r) => r.problem).length ?? 0;
  const tabs = [["upload", "Upload files"], ["chase", `No file on record${chased.length ? ` (${chased.length})` : ""}`]] as const;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-800"><Upload size={26} /> Compliance Bulk Upload</h1>
        <p className="mt-1 text-sm text-slate-500">Upload many documents at once. They are saved as approved.</p>
      </div>

      <div role="tablist" className="flex gap-1 border-b border-slate-200">
        {tabs.map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}
            className={`-mb-px border-b-2 px-4 py-2.5 text-sm font-semibold ${tab === key ? "border-blue-600 text-blue-700" : "border-transparent text-slate-500 hover:text-slate-700"}`}>
            {label}
          </button>
        ))}
      </div>

      {tab === "chase" && <ChaseList onAttach={attach} />}

      {tab === "upload" && loadError && <Problem>{message(loadError, "The clinicians and document types could not be loaded. Please try again.")}</Problem>}

      {tab === "upload" && !loadError && !planned && (
        <>
          <div onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); add([...e.dataTransfer.files]); }}
            className="rounded-2xl border-2 border-dashed border-slate-300 bg-white p-6 text-center">
            <input ref={input} type="file" multiple accept={COMPLIANCE_ACCEPT} className="hidden" aria-label="Files to upload"
              onChange={(e) => { const files = [...(e.target.files ?? [])]; e.target.value = ""; add(files); }} />
            <Btn variant="outline" onClick={() => input.current?.click()}><Upload size={14} /> Choose files</Btn>
            <p className="mt-2 text-xs text-slate-500">or drop them here · {BULK_FILE_HINT}</p>
          </div>

          {drafts.length > 0 && (
            <>
              <ul className="divide-y divide-slate-100 rounded-2xl border border-slate-200 bg-white">
                {drafts.map((draft) => (
                  <DraftRow key={draft.key} draft={draft} clinicians={clinicians} catalogue={catalogue}
                    problem={(showProblems && draftProblem(draft, entryOf(draft))) || serverProblems[draft.key] || null}
                    onChange={(values) => change(draft.key, values)}
                    onRemove={() => setDrafts(drafts.filter((d) => d.key !== draft.key))} />
                ))}
              </ul>
              <div className="flex justify-end">
                <Btn onClick={preview} disabled={previewM.isPending}>
                  {previewM.isPending ? <Spinner /> : <Eye size={14} />} Preview {drafts.length} document{drafts.length === 1 ? "" : "s"}
                </Btn>
              </div>
            </>
          )}
        </>
      )}

      {tab === "upload" && !loadError && planned && (
        <>
          <p className="text-sm text-slate-600">
            {wrong ? `${wrong} of ${planned.length} documents must be corrected. Nothing has been saved.` : "Check each document. Nothing is saved until you confirm."}
          </p>
          <ul className="divide-y divide-slate-100 rounded-2xl border border-slate-200 bg-white">
            {planned.map((row) => <PreviewRow key={row.row} row={row} />)}
          </ul>
          <div className="flex flex-wrap justify-end gap-3">
            <Btn variant="ghost" onClick={() => setPlanned(null)} disabled={saveM.isPending}><ArrowLeft size={14} /> Back to correct</Btn>
            <Btn variant="success" onClick={save} disabled={saveM.isPending || wrong > 0}>
              {saveM.isPending ? <Spinner /> : <Check size={14} />} Save {planned.length} as approved
            </Btn>
          </div>
        </>
      )}
    </div>
  );
}
