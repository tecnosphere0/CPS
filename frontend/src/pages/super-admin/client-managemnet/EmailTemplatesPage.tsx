import React, { useMemo, useState } from "react";
import { Mail, Edit2, Trash2, Tag } from "lucide-react";
import { toast } from "sonner";
import { EntityFilterBar } from "../../../components/shared/EntityFilterBar";
import DataTable from "../../../components/ui/DataTable";
import { ModalShell } from "../../../components/ui/ModalShell";
import { useConfirm } from "../../../contexts/ConfirmContext";
import { useTerminology } from "../../../hooks/useTerminology";
import {
  useEmailTemplates,
  useCreateEmailTemplate,
  useUpdateEmailTemplate,
  useDeleteEmailTemplate,
  EmailTemplate,
  EmailTemplateScope,
} from "../../../hooks/useEmailTemplates";

const SCOPES: EmailTemplateScope[] = ["PCN", "Practice", "Surgery"];

/** The four supported merge fields (CLI 08). Only these are allowed. */
const ALLOWED_PLACEHOLDERS = ["clientName", "pcnName", "contactName", "date"] as const;
const findUnknownPlaceholders = (...texts: string[]): string[] => {
  const re = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;
  const allowed = new Set<string>(ALLOWED_PLACEHOLDERS as readonly string[]);
  const unknown = new Set<string>();
  for (const t of texts) {
    let m: RegExpExecArray | null;
    const r = new RegExp(re);
    while ((m = r.exec(t || "")) !== null) if (!allowed.has(m[1])) unknown.add(m[1]);
  }
  return [...unknown];
};

interface FormState {
  name: string;
  scope: EmailTemplateScope;
  subject: string;
  body: string;
}

const EMPTY_FORM: FormState = { name: "", scope: "PCN", subject: "", body: "" };

/* ── Create / Edit modal ───────────────────────────────────────────────────── */
function EmailTemplateModal({
  existing,
  saving,
  onClose,
  onSave,
}: {
  existing: EmailTemplate | null;
  saving: boolean;
  onClose: () => void;
  onSave: (form: FormState) => void;
}) {
  const { pcnLabel } = useTerminology();
  const [form, setForm] = useState<FormState>(
    existing
      ? { name: existing.name, scope: existing.scope, subject: existing.subject, body: existing.body }
      : EMPTY_FORM
  );

  const placeholders: { token: string; label: string }[] = [
    { token: "{{clientName}}", label: "Client Name" },
    { token: "{{pcnName}}", label: `${pcnLabel} Name` },
    { token: "{{contactName}}", label: "Contact Name" },
    { token: "{{date}}", label: "Date" },
  ];

  const unknown = useMemo(() => findUnknownPlaceholders(form.subject, form.body), [form.subject, form.body]);
  const errors = {
    name: !form.name.trim() ? "Name is required" : "",
    subject: !form.subject.trim() ? "Subject is required" : "",
    body: !form.body.trim() ? "Body is required" : "",
    placeholders: unknown.length ? `Unknown placeholder(s): ${unknown.map((u) => `{{${u}}}`).join(", ")}` : "",
  };
  const valid = !errors.name && !errors.subject && !errors.body && !errors.placeholders;

  const set = (patch: Partial<FormState>) => setForm((f) => ({ ...f, ...patch }));

  const insertToken = (token: string) => set({ body: `${form.body}${form.body && !form.body.endsWith(" ") ? " " : ""}${token}` });

  return (
    <ModalShell
      title={existing ? "Edit Email Template" : "New Email Template"}
      onClose={onClose}
      wide
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="flex-1 py-2.5 rounded-xl border border-slate-200 text-[13px] font-semibold text-slate-600 hover:bg-slate-50 transition-all"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => valid && onSave(form)}
            disabled={!valid || saving}
            className="flex-1 py-2.5 rounded-xl bg-blue-600 text-white text-[13px] font-semibold hover:bg-blue-700 disabled:opacity-50 transition-all"
          >
            {saving ? "Saving…" : existing ? "Save Changes" : "Create Template"}
          </button>
        </>
      }
    >
      <div>
        <label htmlFor="tpl-name" className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-1.5 block">
          Name *
        </label>
        <input
          id="tpl-name"
          value={form.name}
          onChange={(e) => set({ name: e.target.value })}
          placeholder="e.g. Monthly PCN update"
          className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-[13px] text-slate-800 bg-slate-50 focus:outline-none focus:border-blue-400 focus:bg-white transition-all"
        />
        {errors.name && <p className="mt-1 text-[11px] text-red-500">{errors.name}</p>}
      </div>

      <div>
        <label htmlFor="tpl-scope" className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-1.5 block">
          Scope *
        </label>
        <select
          id="tpl-scope"
          value={form.scope}
          onChange={(e) => set({ scope: e.target.value as EmailTemplateScope })}
          className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-[13px] text-slate-800 bg-slate-50 focus:outline-none focus:border-blue-400 focus:bg-white transition-all"
        >
          {SCOPES.map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
        </select>
      </div>

      <div>
        <label htmlFor="tpl-subject" className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-1.5 block">
          Subject *
        </label>
        <input
          id="tpl-subject"
          value={form.subject}
          onChange={(e) => set({ subject: e.target.value })}
          placeholder="e.g. Update for {{clientName}} — {{date}}"
          className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-[13px] text-slate-800 bg-slate-50 focus:outline-none focus:border-blue-400 focus:bg-white transition-all"
        />
        {errors.subject && <p className="mt-1 text-[11px] text-red-500">{errors.subject}</p>}
      </div>

      <div>
        <label htmlFor="tpl-body" className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-1.5 block">
          Body *
        </label>
        <textarea
          id="tpl-body"
          value={form.body}
          onChange={(e) => set({ body: e.target.value })}
          rows={8}
          placeholder="Write the email. Insert merge fields below…"
          className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-[13px] text-slate-800 bg-slate-50 focus:outline-none focus:border-blue-400 focus:bg-white transition-all resize-none font-mono"
        />
        {errors.body && <p className="mt-1 text-[11px] text-red-500">{errors.body}</p>}
      </div>

      <div>
        <p className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">Merge fields (click to insert)</p>
        <div className="flex flex-wrap gap-2">
          {placeholders.map((p) => (
            <button
              key={p.token}
              type="button"
              onClick={() => insertToken(p.token)}
              aria-label={`Insert ${p.label} merge field`}
              title={p.label}
              className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2.5 py-1.5 text-[11px] font-mono font-semibold text-blue-700 hover:bg-blue-100 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            >
              {p.token}
            </button>
          ))}
        </div>
        {errors.placeholders && <p className="mt-2 text-[11px] text-red-500">{errors.placeholders}</p>}
      </div>
    </ModalShell>
  );
}

/* ── Page ──────────────────────────────────────────────────────────────────── */
export function EmailTemplatesPage() {
  const confirm = useConfirm();
  const { pcnLabel } = useTerminology();

  const [search, setSearch] = useState("");
  const [scopeFilter, setScopeFilter] = useState<"" | EmailTemplateScope>("");
  const [modal, setModal] = useState<EmailTemplate | "add" | null>(null);

  const { data, isLoading, isFetching } = useEmailTemplates(scopeFilter || undefined);
  const templates: EmailTemplate[] = data?.templates || [];

  const createTpl = useCreateEmailTemplate();
  const updateTpl = useUpdateEmailTemplate();
  const deleteTpl = useDeleteEmailTemplate();
  const saving = createTpl.isPending || updateTpl.isPending;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return templates;
    return templates.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.subject.toLowerCase().includes(q) ||
        (t.body || "").toLowerCase().includes(q)
    );
  }, [templates, search]);

  const scopeLabel = (s: EmailTemplateScope) => (s === "PCN" ? pcnLabel : s);

  const handleSave = async (form: FormState) => {
    try {
      if (modal && typeof modal !== "string" && (modal._id || modal.id)) {
        await updateTpl.mutateAsync({ id: String(modal._id || modal.id), data: form });
        toast.success("Template updated");
      } else {
        await createTpl.mutateAsync(form);
        toast.success("Template created");
      }
      setModal(null);
    } catch (e: any) {
      toast.error(e?.response?.data?.message || e.message || "Failed to save template");
    }
  };

  const handleDelete = async (t: EmailTemplate) => {
    if (!(await confirm({ title: `Delete "${t.name}"?` }))) return;
    try {
      await deleteTpl.mutateAsync(String(t._id || t.id));
      toast.success("Template deleted");
    } catch (e: any) {
      toast.error(e?.response?.data?.message || e.message || "Failed to delete template");
    }
  };

  const columns = [
    {
      id: "name",
      header: "Template",
      render: (row: EmailTemplate) => (
        <div className="flex items-center gap-2.5">
          <div className="w-7 h-7 rounded-lg bg-blue-600 flex items-center justify-center shrink-0">
            <Mail size={13} className="text-white" />
          </div>
          <span className="font-semibold text-slate-800">{row.name}</span>
        </div>
      ),
    },
    {
      id: "scope",
      header: "Scope",
      render: (row: EmailTemplate) => (
        <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-600">
          <Tag size={10} /> {scopeLabel(row.scope)}
        </span>
      ),
    },
    {
      id: "subject",
      header: "Subject",
      render: (row: EmailTemplate) => (
        <span className="text-sm text-slate-500 max-w-[280px] truncate inline-block align-middle">{row.subject}</span>
      ),
      hideOnMobile: true,
    },
    {
      id: "actions",
      header: "",
      headerClassName: "px-4 py-3 w-20",
      cellClassName: "px-4 py-3 align-top",
      render: (row: EmailTemplate) => (
        <div className="flex items-center gap-1">
          <button
            onClick={() => setModal(row)}
            aria-label={`Edit template ${row.name}`}
            className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-blue-600 hover:bg-blue-50 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            <Edit2 size={14} />
          </button>
          <button
            onClick={() => handleDelete(row)}
            aria-label={`Delete template ${row.name}`}
            className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-red-500 hover:bg-red-50 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
          >
            <Trash2 size={14} />
          </button>
        </div>
      ),
    },
  ];

  return (
    <div>
      <EntityFilterBar
        title="Email Templates"
        itemTypeLabel="Templates"
        breadcrumbs={[
          { label: "Client Management", path: "/dashboard/super-admin/clients" },
          { label: "Email Templates" },
        ]}
        visibleCount={filtered.length}
        totalCount={templates.length}
        onAdd={() => setModal("add")}
        addButtonLabel="Add Template"
        searchPlaceholder="Search by name, subject, body…"
        searchValue={search}
        onSearchChange={setSearch}
      >
        <select
          value={scopeFilter}
          onChange={(e) => setScopeFilter(e.target.value as "" | EmailTemplateScope)}
          aria-label="Filter templates by scope"
          className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-[13px] text-slate-600 outline-none transition-colors focus:border-blue-400"
        >
          <option value="">All Scopes</option>
          {SCOPES.map((s) => (
            <option key={s} value={s}>{scopeLabel(s)}</option>
          ))}
        </select>
        {scopeFilter && (
          <button
            onClick={() => setScopeFilter("")}
            className="flex items-center gap-1 rounded-xl bg-blue-50 px-3 py-2 text-[13px] font-medium text-blue-700 transition-colors hover:bg-blue-100"
          >
            Clear Filters
          </button>
        )}
      </EntityFilterBar>

      <div className="mt-6">
        <DataTable
          columns={columns}
          data={filtered}
          rowKey={(row: EmailTemplate) => String(row._id || row.id)}
          loading={isLoading || isFetching}
          loadingText="Loading templates…"
          emptyTitle="No email templates found"
          emptyDescription={search || scopeFilter ? "Try adjusting your filters." : "Click 'Add Template' to create one."}
          initialPageSize={10}
          pageSizeOptions={[10, 20, 50]}
        />
      </div>

      {modal && (
        <EmailTemplateModal
          existing={modal === "add" ? null : modal}
          saving={saving}
          onClose={() => setModal(null)}
          onSave={handleSave}
        />
      )}
    </div>
  );
}

export default EmailTemplatesPage;
