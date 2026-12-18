import React, { useMemo, useState } from "react";
import {
  FileSignature, Plus, Eye, Edit2, Trash2, X, Check, SlidersHorizontal,
  RefreshCw, AlertCircle, ChevronDown, ArrowLeft,
} from "lucide-react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  useContracts, useCreateContract, useUpdateContract, useDeleteContract,
} from "../../../hooks/useContracts";
import { buildContractListParams } from "../../../lib/contractListParams";
import { usePCNs } from "../../../hooks/usePCN";
import { usePractices } from "../../../hooks/usePractice";
import { useAllUsers } from "../../../hooks/useAuth";
import DataTable from "../../../components/ui/DataTable";
import { DebouncedSearchInput } from "../../../components/shared/DebouncedSearchInput";
import { useConfirm } from "../../../contexts/ConfirmContext";
import { useAppSelector } from "../../../hooks/redux";
import { canManageContracts, canEditContract } from "../../../config/contractRoleVisibility";
import { fmtDate } from "../../../lib/formatters";
import { toast } from "sonner";

/* Mirror of the backend contractConfig enums (flagged working defaults, A-pt* — §10). */
const CONTRACT_TYPES = ["ARRS", "EA", "Direct"];
const CONTRACT_STATUSES = ["draft", "active", "renewing", "renewal_due", "expired", "terminated"];
const CLIENT_TYPES = ["PCN", "Practice"];
const RENEWAL_WINDOWS = [
  { label: "Any renewal", value: "" },
  { label: "Due ≤ 30 days", value: "30" },
  { label: "Due ≤ 60 days", value: "60" },
  { label: "Due ≤ 90 days", value: "90" },
];

const STATUS_STYLES: Record<string, string> = {
  draft:       "bg-slate-50 text-slate-600 border-slate-200",
  active:      "bg-emerald-50 text-emerald-700 border-emerald-200",
  renewing:    "bg-indigo-50 text-indigo-700 border-indigo-200",
  renewal_due: "bg-amber-50 text-amber-700 border-amber-200",
  expired:     "bg-red-50 text-red-700 border-red-200",
  terminated:  "bg-slate-100 text-slate-500 border-slate-200",
};
const TYPE_STYLES: Record<string, string> = {
  ARRS:   "bg-blue-50 text-blue-700",
  EA:     "bg-green-50 text-green-700",
  Direct: "bg-orange-50 text-orange-700",
};

interface FProps { label: string; children: React.ReactNode; }
const F: React.FC<FProps> = ({ label, children }) => (
  <div className="flex flex-col gap-1.5">
    <label className="text-[11px] font-bold uppercase tracking-widest text-slate-400">{label}</label>
    {children}
  </div>
);

const Select: React.FC<React.SelectHTMLAttributes<HTMLSelectElement>> = ({ className = "", children, ...p }) => (
  <div className="relative">
    <select
      {...p}
      className={`w-full appearance-none bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 pr-8 text-sm text-slate-700 font-medium focus:outline-none focus:border-blue-400 focus:bg-white cursor-pointer transition-all ${className}`}
    >
      {children}
    </select>
    <ChevronDown size={13} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
  </div>
);

const Input: React.FC<React.InputHTMLAttributes<HTMLInputElement>> = ({ className = "", ...p }) => (
  <input
    {...p}
    className={`w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-sm text-slate-700 font-medium placeholder:text-slate-400 focus:outline-none focus:border-blue-400 focus:bg-white transition-all ${className}`}
  />
);

interface ContractForm {
  title: string;
  clientType: string;
  client: string;
  contractType: string;
  service: string;
  status: string;
  startDate: string;
  endDate: string;
  renewalDate: string;
  contractValue: string;
  hourlyRate: string;
  responsibleOpsManager: string;
  newBusinessOrRenewal: string;
  reasonWon: string;
}

const buildForm = (c?: any): ContractForm => ({
  title:        c?.title || "",
  clientType:   c?.clientType || "PCN",
  client:       c?.client || "",
  contractType: c?.contractType || "Direct",
  service:      c?.service || "",
  status:       c?.status || "draft",
  startDate:    c?.startDate ? String(c.startDate).slice(0, 10) : "",
  endDate:      c?.endDate ? String(c.endDate).slice(0, 10) : "",
  renewalDate:  c?.renewalDate ? String(c.renewalDate).slice(0, 10) : "",
  contractValue: c?.money?.contractValue != null ? String(c.money.contractValue) : "",
  hourlyRate:    c?.money?.hourlyRate != null ? String(c.money.hourlyRate) : "",
  responsibleOpsManager: c?.responsibleOpsManager || "",
  newBusinessOrRenewal:  c?.newBusinessOrRenewal || "new_business",
  reasonWon:    c?.reasonWon || "",
});

/* ══════════ CONTRACT MODAL (create / edit) ══════════ */
interface ModalProps {
  existing?: any;
  clients: { id: string; name: string; type: string }[];
  users: any[];
  onClose: () => void;
  onSave: (form: ContractForm) => Promise<void>;
}
const ContractModal: React.FC<ModalProps> = ({ existing, clients, users, onClose, onSave }) => {
  const [form, setForm] = useState<ContractForm>(() => buildForm(existing));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const set = (key: keyof ContractForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  const clientsForType = clients.filter((c) => c.type === form.clientType);

  const handle = async () => {
    if (!form.title.trim()) { setError("Contract title is required"); return; }
    if (!form.client) { setError("A client is required"); return; }
    setSaving(true); setError("");
    try {
      await onSave(form);
      onClose();
    } catch (e: any) {
      setError(e?.response?.data?.message || e?.response?.data?.errors?.[0]?.message || e.message || "Save failed");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-slate-900/60 backdrop-blur-sm p-0 sm:p-4">
      <div className="bg-white w-full sm:max-w-2xl rounded-t-3xl sm:rounded-2xl shadow-2xl border-t sm:border border-slate-200 max-h-[92vh] flex flex-col">
        <div className="flex items-center justify-between px-5 sm:px-6 py-4 border-b border-slate-100">
          <div>
            <h3 className="text-base font-bold text-slate-800">{existing ? "Edit Contract" : "New Contract"}</h3>
            <p className="text-xs text-slate-400 mt-0.5">Module 4 · Contract Management</p>
          </div>
          <button onClick={onClose} className="w-9 h-9 rounded-xl flex items-center justify-center text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition-all">
            <X size={18} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 sm:px-6 py-5 space-y-4">
          {error && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 flex items-center gap-2 text-sm text-red-700">
              <AlertCircle size={14} className="shrink-0" /> {error}
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2"><F label="Title"><Input value={form.title} onChange={set("title")} placeholder="ARRS Pharmacist Agreement" /></F></div>
            <F label="Client Type">
              <Select value={form.clientType} onChange={(e) => setForm((f) => ({ ...f, clientType: e.target.value, client: "" }))}>
                {CLIENT_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              </Select>
            </F>
            <F label="Client">
              <Select value={form.client} onChange={set("client")}>
                <option value="">— Select client —</option>
                {clientsForType.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </F>
            <F label="Contract Type">
              <Select value={form.contractType} onChange={set("contractType")}>
                {CONTRACT_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              </Select>
            </F>
            <F label="Status">
              <Select value={form.status} onChange={set("status")}>
                {CONTRACT_STATUSES.map((s) => <option key={s} value={s}>{s.replace("_", " ")}</option>)}
              </Select>
            </F>
            <div className="sm:col-span-2"><F label="Service"><Input value={form.service} onChange={set("service")} placeholder="Clinical Pharmacy" /></F></div>
            <F label="Start Date"><Input type="date" value={form.startDate} onChange={set("startDate")} /></F>
            <F label="End Date"><Input type="date" value={form.endDate} onChange={set("endDate")} /></F>
            <F label="Renewal Date"><Input type="date" value={form.renewalDate} onChange={set("renewalDate")} /></F>
            <F label="Responsible Ops Manager">
              <Select value={form.responsibleOpsManager} onChange={set("responsibleOpsManager")}>
                <option value="">— None —</option>
                {users.map((u) => <option key={u._id || u.id} value={u._id || u.id}>{u.fullName || u.name || u.email}</option>)}
              </Select>
            </F>
            <F label="New business / renewal">
              <Select value={form.newBusinessOrRenewal} onChange={set("newBusinessOrRenewal")}>
                <option value="new_business">New business</option>
                <option value="renewal">Renewal</option>
              </Select>
            </F>
            <div className="sm:col-span-2"><F label="Reason Won"><Input value={form.reasonWon} onChange={set("reasonWon")} placeholder="Why/how the contract was won" /></F></div>
            <F label="Contract Value (£)"><Input type="number" min="0" step="0.01" value={form.contractValue} onChange={set("contractValue")} placeholder="0.00" /></F>
            <F label="Hourly Rate (£)"><Input type="number" min="0" step="0.01" value={form.hourlyRate} onChange={set("hourlyRate")} placeholder="0.00" /></F>
          </div>
        </div>

        <div className="flex gap-3 px-5 sm:px-6 py-4 border-t border-slate-100">
          <button onClick={onClose} className="flex-1 px-4 py-3 rounded-xl border border-slate-200 text-sm font-bold text-slate-600 hover:bg-slate-50 transition-all">Cancel</button>
          <button onClick={handle} disabled={saving}
            className="flex-1 px-4 py-3 rounded-xl bg-blue-600 text-white text-sm font-bold hover:bg-blue-700 disabled:opacity-50 inline-flex items-center justify-center gap-2 transition-all">
            {saving ? <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" /> : <Check size={15} />}
            {saving ? "Saving…" : "Save Contract"}
          </button>
        </div>
      </div>
    </div>
  );
};

/* ══════════ MAIN PAGE ══════════ */
export default function ContractsListPage() {
  const confirm = useConfirm();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const user = useAppSelector((s: any) => s.auth?.user);
  const role = user?.role || "";
  const userId = user?._id || user?.id || "";

  // Client-scoped view (reached from a PCN/Practice record): ?client=&clientType=&clientName=
  const scopedClient = searchParams.get("client") || "";
  const scopedClientType = searchParams.get("clientType") || "";
  const scopedClientName = searchParams.get("clientName") || "";

  const [filters, setFilters] = useState<Record<string, string>>({
    search: "", client: scopedClient, clientType: scopedClientType, type: "", status: "", renewalWithinDays: "", ownerUserId: "",
  });
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [modal, setModal] = useState<any>(null);

  const { data, isLoading, isFetching, refetch } = useContracts(buildContractListParams(filters));
  const pcnsQ = usePCNs();
  const practicesQ = usePractices();
  const usersQ = useAllUsers();
  const createM = useCreateContract();
  const updateM = useUpdateContract();
  const deleteM = useDeleteContract();

  const contracts = (data?.contracts || []).map((c: any) => ({ ...(c.data || c), _id: c._id || c.id, money: c.money }));
  const users = (usersQ.data as any)?.users || usersQ.data || [];
  const clients = useMemo(() => {
    const pcns = (pcnsQ.data?.pcns || pcnsQ.data || []).map((p: any) => ({ id: p._id || p.id, name: p.name, type: "PCN" }));
    const practices = (practicesQ.data?.practices || practicesQ.data || []).map((p: any) => ({ id: p._id || p.id, name: p.name, type: "Practice" }));
    return [...pcns, ...practices];
  }, [pcnsQ.data, practicesQ.data]);

  const canManage = canManageContracts(role);
  const setFilter = (patch: Record<string, string>) => setFilters((f) => ({ ...f, ...patch }));
  const hasActiveFilters = Boolean(filters.search || filters.type || filters.status || filters.renewalWithinDays || filters.ownerUserId || (!scopedClient && filters.client));

  const handleSave = async (form: ContractForm) => {
    const payload: Record<string, unknown> = {
      title: form.title, clientType: form.clientType, client: form.client, contractType: form.contractType,
      service: form.service, status: form.status,
      startDate: form.startDate || null, endDate: form.endDate || null, renewalDate: form.renewalDate || null,
      responsibleOpsManager: form.responsibleOpsManager || null,
      newBusinessOrRenewal: form.newBusinessOrRenewal || "new_business",
      reasonWon: form.reasonWon || "",
    };
    if (form.contractValue !== "") payload.contractValue = Number(form.contractValue);
    if (form.hourlyRate !== "") payload.hourlyRate = Number(form.hourlyRate);
    try {
      if (modal?.contract) {
        await updateM.mutateAsync({ id: modal.contract._id, data: payload });
        toast.success("Contract updated");
      } else {
        await createM.mutateAsync(payload);
        toast.success("Contract created");
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.message || "Failed to save contract");
      throw err;
    }
  };

  const handleDelete = async (c: any) => {
    if (!await confirm({ title: `Terminate contract "${c.title}"? It will be marked terminated.` })) return;
    try {
      await deleteM.mutateAsync(c._id);
      toast.success("Contract terminated");
    } catch (err: any) {
      toast.error(err?.response?.data?.message || "Failed to delete contract");
    }
  };

  const columns = useMemo(() => ([
    {
      header: "Contract",
      render: (c: any) => (
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-2xl bg-gradient-to-br from-blue-50 to-indigo-50 border border-blue-100 flex items-center justify-center shrink-0">
            <FileSignature size={15} className="text-blue-600" />
          </div>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-slate-800 truncate leading-tight">{c.title || "—"}</p>
            <p className="text-xs text-slate-400 truncate mt-0.5">{c.clientName || "—"}</p>
          </div>
        </div>
      ),
    },
    {
      header: "Type",
      render: (c: any) => (
        <span className={`px-2.5 py-1 rounded-lg text-[11px] font-bold whitespace-nowrap ${TYPE_STYLES[c.contractType] || "text-slate-600"}`}>
          {c.contractType || "—"}
        </span>
      ),
    },
    {
      header: "Status",
      render: (c: any) => (
        <span className={`px-2.5 py-1 rounded-lg text-[11px] font-bold uppercase tracking-wider border whitespace-nowrap ${STATUS_STYLES[c.status] || "bg-slate-50 text-slate-600 border-slate-200"}`}>
          {String(c.status || "—").replace("_", " ")}
        </span>
      ),
    },
    {
      header: "Value",
      render: (c: any) => <span className="text-sm font-semibold text-slate-700 whitespace-nowrap">{c.money?.contractValueFormatted || "—"}</span>,
    },
    {
      header: "Renewal",
      render: (c: any) => <span className="text-sm text-slate-600 whitespace-nowrap">{c.renewalDate ? fmtDate(c.renewalDate) : "—"}</span>,
    },
    {
      header: "",
      render: (c: any) => (
        <div className="flex items-center gap-1.5 justify-end">
          <button onClick={() => navigate(`/dashboard/contracts/${c._id}`)} title="View" className="h-8 w-8 rounded-lg border border-blue-200 bg-blue-50 text-blue-600 hover:bg-blue-100 inline-flex items-center justify-center transition-all">
            <Eye size={13} />
          </button>
          {canEditContract(role, c, userId) && (
            <>
              <button onClick={() => setModal({ contract: c })} title="Edit" className="h-8 w-8 rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-50 inline-flex items-center justify-center transition-all">
                <Edit2 size={13} />
              </button>
              <button onClick={() => handleDelete(c)} title="Terminate" className="h-8 w-8 rounded-lg bg-red-50 border border-red-200 text-red-500 hover:bg-red-100 inline-flex items-center justify-center transition-all">
                <Trash2 size={13} />
              </button>
            </>
          )}
        </div>
      ),
    },
  // eslint-disable-next-line react-hooks/exhaustive-deps
  ]), [role, userId]);

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-2xl bg-gradient-to-br from-blue-500 to-indigo-600 flex items-center justify-center shadow-md shadow-blue-200 shrink-0">
            <FileSignature size={20} className="text-white" />
          </div>
          <div>
            <h1 className="text-lg sm:text-2xl font-extrabold text-slate-800 leading-tight">Contracts</h1>
            <p className="text-xs text-slate-400">Module 4 · Contract Management</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => setFiltersOpen(!filtersOpen)}
            className={`lg:hidden h-9 w-9 rounded-xl border flex items-center justify-center transition-all relative ${filtersOpen ? "bg-blue-600 border-blue-600 text-white" : "border-slate-200 text-slate-500 hover:bg-slate-50"}`}>
            <SlidersHorizontal size={15} />
            {hasActiveFilters && <span className="absolute -top-1 -right-1 w-2.5 h-2.5 bg-blue-500 rounded-full border-2 border-white" />}
          </button>
          <button onClick={() => refetch()} className="h-9 px-3 rounded-xl border border-slate-200 text-slate-600 text-sm font-semibold hover:bg-slate-50 inline-flex items-center gap-1.5 transition-all">
            <RefreshCw size={13} className={isFetching ? "animate-spin" : ""} />
            <span className="hidden sm:inline">Refresh</span>
          </button>
          {canManage && (
            <button onClick={() => setModal({})} className="h-9 px-3 sm:px-4 rounded-xl bg-blue-600 text-white text-sm font-bold hover:bg-blue-700 inline-flex items-center gap-1.5 shadow-sm shadow-blue-200 transition-all">
              <Plus size={15} />
              <span className="hidden sm:inline">New contract</span>
              <span className="sm:hidden">New</span>
            </button>
          )}
        </div>
      </div>

      {/* Client-scoped banner (reached from a client record) */}
      {scopedClient && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-blue-200 bg-blue-50 px-4 py-2.5">
          <p className="text-sm text-blue-800 font-semibold truncate">
            Contracts for {scopedClientName || "this client"}{scopedClientType ? ` (${scopedClientType})` : ""}
          </p>
          <button onClick={() => { setFilter({ client: "", clientType: "" }); navigate("/dashboard/contracts"); }}
            className="shrink-0 text-xs font-bold text-blue-600 hover:text-blue-700 inline-flex items-center gap-1">
            <ArrowLeft size={12} /> All contracts
          </button>
        </div>
      )}

      {/* Filters */}
      <div className={`${filtersOpen ? "block" : "hidden"} lg:block`}>
        <div className="bg-white rounded-2xl border border-slate-200 p-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="relative sm:col-span-2 lg:col-span-1">
              <DebouncedSearchInput
                value={filters.search}
                onSearchChange={(val) => setFilter({ search: val })}
                placeholder="Search title, reference…"
                className="w-full bg-slate-50 border border-slate-200 rounded-xl text-sm text-slate-700 placeholder:text-slate-400 focus:border-blue-400 focus:bg-white transition-all"
              />
            </div>
            {!scopedClient && (
              <Select value={filters.client} onChange={(e) => setFilter({ client: e.target.value })}>
                <option value="">All clients</option>
                {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            )}
            <Select value={filters.type} onChange={(e) => setFilter({ type: e.target.value })}>
              <option value="">All types</option>
              {CONTRACT_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
            </Select>
            <Select value={filters.status} onChange={(e) => setFilter({ status: e.target.value })}>
              <option value="">All statuses</option>
              {CONTRACT_STATUSES.map((s) => <option key={s} value={s}>{s.replace("_", " ")}</option>)}
            </Select>
            <Select value={filters.renewalWithinDays} onChange={(e) => setFilter({ renewalWithinDays: e.target.value })}>
              {RENEWAL_WINDOWS.map((w) => <option key={w.value} value={w.value}>{w.label}</option>)}
            </Select>
            <Select value={filters.ownerUserId} onChange={(e) => setFilter({ ownerUserId: e.target.value })}>
              <option value="">Any owner</option>
              {users.map((u: any) => <option key={u._id || u.id} value={u._id || u.id}>{u.fullName || u.name || u.email}</option>)}
            </Select>
          </div>
          {hasActiveFilters && (
            <div className="mt-3 pt-3 border-t border-slate-100 flex items-center justify-between">
              <p className="text-xs text-slate-400">Filters applied</p>
              <button onClick={() => setFilters({ search: "", client: scopedClient, clientType: scopedClientType, type: "", status: "", renewalWithinDays: "", ownerUserId: "" })}
                className="text-xs font-bold text-blue-600 hover:text-blue-700 inline-flex items-center gap-1">
                <X size={11} /> Clear all
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Table */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-sm">
        <DataTable
          columns={columns}
          data={contracts}
          loading={isLoading || isFetching}
          emptyTitle="No contracts found"
          emptyDescription={canManage ? "Create a contract or adjust your filters." : "Try adjusting your filters."}
        />
      </div>

      {modal && (
        <ContractModal
          existing={modal.contract}
          clients={clients}
          users={users}
          onClose={() => setModal(null)}
          onSave={handleSave}
        />
      )}
    </div>
  );
}
