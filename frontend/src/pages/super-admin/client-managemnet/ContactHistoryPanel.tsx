import React, { useState, useEffect, useRef } from "react";
import {
  MessageSquare, Phone, Mail, Users, FileText, AlertTriangle,
  HardDrive, Star, Plus, Search, Trash2, Edit2, X, Check, Clock,
  Wifi, CalendarCheck, Target, Eye, ChevronDown, ChevronUp, LucideIcon
} from "lucide-react";
import {
  useHistory,
  useAddHistory,
  useUpdateHistory,
  useToggleStar,
  useDeleteHistory,
  useLogCommunicationAccess,
} from "../../../hooks/useHistory";
import { toast } from "sonner";
import { useConfirm } from "../../../contexts/ConfirmContext";

/* ══════════════════════════════════════════════════════════════════
   CONSTANTS
══════════════════════════════════════════════════════════════════ */
interface TypeMeta {
  icon: LucideIcon;
  color: string;
  bg: string;
  border: string;
  label: string;
}

const TYPE_META: Record<string, TypeMeta> = {
  call:          { icon: Phone,         color: "text-green-600",  bg: "bg-green-50",  border: "border-green-200",  label: "Call"          },
  email:         { icon: Mail,          color: "text-blue-600",   bg: "bg-blue-50",   border: "border-blue-200",   label: "Email"         },
  meeting:       { icon: Users,         color: "text-purple-600", bg: "bg-purple-50", border: "border-purple-200", label: "Meeting"       },
  note:          { icon: FileText,      color: "text-slate-600",  bg: "bg-slate-50",  border: "border-slate-200",  label: "Note"          },
  complaint:     { icon: AlertTriangle, color: "text-red-600",    bg: "bg-red-50",    border: "border-red-200",    label: "Complaint"     },
  document:      { icon: HardDrive,     color: "text-amber-600",  bg: "bg-amber-50",  border: "border-amber-200",  label: "Document"      },
  system_access: { icon: Wifi,          color: "text-cyan-600",   bg: "bg-cyan-50",   border: "border-cyan-200",   label: "System Access" },
};

/* ══════════════════════════════════════════════════════════════════
   TYPES
══════════════════════════════════════════════════════════════════ */
export interface ContactLog {
  _id?: string;
  id?: string;
  type?: string;
  subject?: string;
  notes?: string;
  detail?: string;
  date?: string | Date;
  time?: string;
  outcome?: string;
  followUpDate?: string | Date;
  followUpNote?: string;
  starred?: boolean;
  readBy?: Array<{ user: string; userName?: string; readAt: string | Date }>;
  isMassEmail?: boolean;
  createdBy?: { name: string };
}

export interface FormState {
  type: string;
  subject: string;
  notes: string;
  date: string;
  time: string;
  outcome: string;
  followUpDate: string;
  followUpNote: string;
}

/* ══════════════════════════════════════════════════════════════════
   HELPERS
══════════════════════════════════════════════════════════════════ */
/**
 * Normalize entityType to match backend expectations.
 * Backend normalizeEntityType() expects exactly: "PCN" | "Practice" | "Federation" | "ICB"
 */
const normalizeEntityType = (raw: string = ""): string => {
  const s = String(raw).trim().toLowerCase();
  if (s === "pcn")        return "PCN";
  if (s === "practice")   return "Practice";
  if (s === "federation") return "Federation";
  if (s === "icb")        return "ICB";
  return raw; // already correct
};

const fmtDate = (d: string | Date | undefined | null) =>
  d ? new Date(d).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "";

const fmtTime = (d: string | Date | undefined | null, t?: string | null) =>
  t || (d ? new Date(d).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : "");

/**
 * Build a clean initial form state.
 */
const buildFormState = (existing: ContactLog | null = null): FormState => ({
  type:         existing?.type         ?? "call",
  subject:      existing?.subject      ?? "",
  notes:        existing?.notes        ?? existing?.detail ?? "",   // alias fix
  date:         existing?.date
                  ? new Date(existing.date).toISOString().split("T")[0]
                  : new Date().toISOString().split("T")[0],
  time:         existing?.time         ?? new Date().toTimeString().slice(0, 5),
  outcome:      existing?.outcome      ?? "",
  followUpDate: existing?.followUpDate
                  ? new Date(existing.followUpDate).toISOString().split("T")[0]
                  : "",
  followUpNote: existing?.followUpNote ?? "",
});

/* ══════════════════════════════════════════════════════════════════
   LOG MODAL
══════════════════════════════════════════════════════════════════ */
interface LogModalProps {
  onClose: () => void;
  onSave: (form: FormState) => Promise<void>;
  existing: ContactLog | null;
}

const LogModal: React.FC<LogModalProps> = ({ onClose, onSave, existing }) => {
  const isEditMode = !!existing;
  const [form,   setForm]   = useState<FormState>(() => buildFormState(existing));
  const [saving, setSaving] = useState(false);
  const [err,    setErr]    = useState("");

  const set = (key: keyof FormState, val: string) => setForm((f) => ({ ...f, [key]: val }));

  const handle = async () => {
    setErr("");
    if (!form.subject.trim()) { setErr("Subject is required."); return; }
    setSaving(true);
    try {
      await onSave(form);
      onClose();
    } catch (e: any) {
      setErr(e?.response?.data?.message || e.message || "Save failed.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-sm p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-lg border border-slate-200 max-h-[92vh] flex flex-col">

        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 shrink-0">
          <h3 className="text-base font-bold text-slate-800">
            {isEditMode ? "Edit Log" : "Add Contact Log"}
          </h3>
          <button
            onClick={onClose}
            aria-label="Close dialog"
            className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-4 [scrollbar-width:thin]">

          {/* Type picker */}
          <div>
            <label className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-2 block">Type</label>
            <div className="grid grid-cols-4 gap-2">
              {Object.entries(TYPE_META).map(([k, v]) => {
                const Icon = v.icon;
                return (
                  <button
                    key={k}
                    onClick={() => set("type", k)}
                    className={`flex flex-col items-center gap-1.5 p-3 rounded-xl border text-xs font-semibold transition-all
                      ${form.type === k
                        ? `${v.bg} ${v.border} ${v.color}`
                        : "bg-slate-50 border-slate-200 text-slate-500 hover:bg-slate-100"}`}
                  >
                    <Icon size={16} />{v.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Subject */}
          <div>
            <label className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-1.5 block">Subject *</label>
            <input
              value={form.subject}
              onChange={(e) => set("subject", e.target.value)}
              placeholder="Brief description…"
              className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-800 bg-slate-50 focus:outline-none focus:border-blue-400 focus:bg-white transition-all placeholder:text-slate-400"
            />
          </div>

          {/* Notes */}
          <div>
            <label className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-1.5 block">Notes</label>
            <textarea
              value={form.notes}
              onChange={(e) => set("notes", e.target.value)}
              rows={3}
              placeholder="Detailed notes…"
              className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-800 bg-slate-50 focus:outline-none focus:border-blue-400 focus:bg-white transition-all resize-none placeholder:text-slate-400"
            />
          </div>

          {/* Date + Time */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-1.5 block">Date</label>
              <input
                type="date"
                value={form.date}
                onChange={(e) => set("date", e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-800 bg-slate-50 focus:outline-none focus:border-blue-400 focus:bg-white transition-all"
              />
            </div>
            <div>
              <label className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-1.5 block">Time</label>
              <input
                type="time"
                value={form.time}
                onChange={(e) => set("time", e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-800 bg-slate-50 focus:outline-none focus:border-blue-400 focus:bg-white transition-all"
              />
            </div>
          </div>

          {/* Outcome */}
          <div>
            <label className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-1.5 flex items-center gap-1.5">
              <Target size={11} /> Outcome
            </label>
            <input
              value={form.outcome}
              onChange={(e) => set("outcome", e.target.value)}
              placeholder="What was the result of this contact?"
              className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-800 bg-slate-50 focus:outline-none focus:border-blue-400 focus:bg-white transition-all placeholder:text-slate-400"
            />
          </div>

          {/* Follow-up */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-1.5 block">Follow-up Date</label>
              <input
                type="date"
                value={form.followUpDate}
                onChange={(e) => set("followUpDate", e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-800 bg-slate-50 focus:outline-none focus:border-blue-400 focus:bg-white transition-all"
              />
            </div>
            <div>
              <label className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-1.5 block">Follow-up Note</label>
              <input
                value={form.followUpNote}
                onChange={(e) => set("followUpNote", e.target.value)}
                placeholder="Action needed…"
                className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-800 bg-slate-50 focus:outline-none focus:border-blue-400 focus:bg-white transition-all placeholder:text-slate-400"
              />
            </div>
          </div>

          {/* Error */}
          {err && (
            <p className="text-xs text-red-500 font-medium bg-red-50 border border-red-200 rounded-lg px-3 py-2">
              {err}
            </p>
          )}
        </div>

        {/* Footer */}
        <div className="flex gap-3 px-6 pb-5 pt-3 border-t border-slate-100 shrink-0">
          <button
            onClick={onClose}
            className="flex-1 py-2.5 rounded-xl border border-slate-200 text-sm font-semibold text-slate-600 hover:bg-slate-50 transition-all"
          >
            Cancel
          </button>
          <button
            onClick={handle}
            disabled={saving || !form.subject.trim()}
            className="flex-1 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 disabled:opacity-50 transition-all flex items-center justify-center gap-2"
          >
            {saving
              ? <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
              : <Check size={15} />}
            {isEditMode ? "Save Changes" : "Add Log"}
          </button>
        </div>
      </div>
    </div>
  );
};

/* ══════════════════════════════════════════════════════════════════
   MAIN COMPONENT
══════════════════════════════════════════════════════════════════ */
interface ContactHistoryPanelProps {
  entityType: string;
  entityId: string;
}

export default function ContactHistoryPanel({ entityType, entityId }: ContactHistoryPanelProps) {
    const confirm = useConfirm();
  const [filterType, setFilterType] = useState("all");
  const [starred,    setStarred]    = useState(false);
  const [search,     setSearch]     = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [dateFrom,   setDateFrom]   = useState("");
  const [dateTo,     setDateTo]     = useState("");

  // Debounce search (~300ms) so it hits the backend across the FULL history, not one page.
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  const [modalMode,  setModalMode]  = useState<"add" | "edit" | null>(null);
  const [editingLog, setEditingLog] = useState<ContactLog | null>(null);
  const [modalKey,   setModalKey]   = useState(0);

  const apiEntityType = normalizeEntityType(entityType);

  const params: Record<string, string> = {};
  if (filterType !== "all") params.type     = filterType;
  if (starred)              params.starred  = "true";
  if (debouncedSearch)      params.search   = debouncedSearch;
  if (dateFrom)             params.dateFrom = dateFrom;
  if (dateTo)               params.dateTo   = dateTo;

  const { data, isLoading, isError, error } = useHistory(apiEntityType, entityId, params);
  const logs: ContactLog[] = data?.logs ?? [];
  const total: number = typeof data?.total === "number" ? data.total : logs.length;
  const hasFilter = !!(debouncedSearch || dateFrom || dateTo || starred || filterType !== "all");

  const addHistory    = useAddHistory(apiEntityType, entityId);
  const updateHistory = useUpdateHistory(apiEntityType, entityId);
  const toggleStar    = useToggleStar(apiEntityType, entityId);
  const deleteHistory = useDeleteHistory(apiEntityType, entityId);
  const logAccessMut  = useLogCommunicationAccess(apiEntityType, entityId);

  // CLI 05: record who opened a communication, and show it. Fire once per entry on first open.
  const [expandedAccess, setExpandedAccess] = useState<Record<string, boolean>>({});
  const accessedRef = useRef<Set<string>>(new Set());
  const toggleAccess = (logId: string) => {
    if (!logId) return;
    setExpandedAccess((c) => {
      const open = !c[logId];
      if (open && !accessedRef.current.has(logId)) {
        accessedRef.current.add(logId);
        logAccessMut.mutate(logId); // fire-and-forget; refreshes readBy on success
      }
      return { ...c, [logId]: open };
    });
  };

  /* ── Open handlers ── */
  const openAdd = () => {
    setEditingLog(null);
    setModalMode("add");
    setModalKey((k) => k + 1);
  };

  const openEdit = (log: ContactLog) => {
    setEditingLog(log);
    setModalMode("edit");
    setModalKey((k) => k + 1);
  };

  const closeModal = () => {
    setModalMode(null);
    setEditingLog(null);
  };

  /* 🔹 Save handler 🔹 */
  const handleSave = async (form: FormState) => {
    try {
      if (modalMode === "edit" && editingLog) {
        await updateHistory.mutateAsync({ logId: editingLog._id || editingLog.id || "", data: form as any });
        toast.success("Log updated successfully");
      } else {
        await addHistory.mutateAsync(form as any);
        toast.success("Log added successfully");
      }
    } catch (err: any) {
      toast.error(err.response?.data?.message || "Failed to save log. Please try again.");
      throw err; // Re-throw to let LogModal catch it
    }
  };

  /* 🔹 Delete handler 🔹 */
  const handleDelete = async (logId: string) => {
    if (!await confirm({ title: "Delete this log entry?" })) return;
    try {
      await deleteHistory.mutateAsync(logId);
      toast.success("Log deleted successfully");
    } catch (err: any) {
      toast.error(err.response?.data?.message || "Failed to delete log. Please try again.");
    }
  };

  /* 🔹 Star handler 🔹 */
  const handleToggleStar = async (logId: string) => {
    try {
      await toggleStar.mutateAsync(logId);
      toast.success("Star status updated");
    } catch (err: any) {
      toast.error(err.response?.data?.message || "Failed to update star status. Please try again.");
    }
  };

  /* Search, type, starred and date-range are all applied SERVER-SIDE via `params` above,
     so they cover the entity's full history (not just the loaded page). */

  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">

      {/* ── Header ── */}
      <div className="px-6 py-5 border-b border-slate-100 flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2.5 flex-1 min-w-0">
          <MessageSquare size={20} className="text-blue-600 shrink-0" />
          <h3 className="text-base font-bold text-slate-800">Contact History</h3>
          <span className="text-xs bg-slate-100 text-slate-500 font-bold px-2.5 py-1 rounded-full">
            {total} {total === 1 ? "entry" : "entries"}
          </span>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {/* Search (server-side, debounced) */}
          <div className="relative w-full sm:w-auto">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search logs…"
              className="pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-200 bg-slate-50 text-slate-700 focus:outline-none focus:border-blue-400 focus:bg-white transition-all w-full sm:w-44"
            />
          </div>

          {/* Date range */}
          <div className="flex items-center gap-1.5">
            <input
              type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)}
              aria-label="From date" max={dateTo || undefined}
              className="text-sm rounded-lg border border-slate-200 bg-slate-50 text-slate-600 px-2.5 py-2 focus:outline-none focus:border-blue-400 cursor-pointer"
            />
            <span className="text-xs text-slate-400">to</span>
            <input
              type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)}
              aria-label="To date" min={dateFrom || undefined}
              className="text-sm rounded-lg border border-slate-200 bg-slate-50 text-slate-600 px-2.5 py-2 focus:outline-none focus:border-blue-400 cursor-pointer"
            />
            {(dateFrom || dateTo) && (
              <button
                onClick={() => { setDateFrom(""); setDateTo(""); }}
                title="Clear dates"
                className="text-xs font-semibold text-slate-400 hover:text-slate-700 px-1"
              >
                Clear
              </button>
            )}
          </div>

          {/* Type filter */}
          <select
            value={filterType}
            onChange={(e) => setFilterType(e.target.value)}
            className="text-sm rounded-lg border border-slate-200 bg-slate-50 text-slate-600 px-3 py-2 focus:outline-none focus:border-blue-400 cursor-pointer"
          >
            <option value="all">All Types</option>
            {Object.entries(TYPE_META).map(([k, v]) => (
              <option key={k} value={k}>{v.label}</option>
            ))}
          </select>

          {/* Starred toggle */}
          <button
            onClick={() => setStarred((s) => !s)}
            className={`flex items-center gap-1.5 px-3 py-2 rounded-lg border text-sm font-semibold transition-all
              ${starred
                ? "bg-amber-50 border-amber-300 text-amber-600"
                : "bg-slate-50 border-slate-200 text-slate-500 hover:bg-amber-50 hover:border-amber-200 hover:text-amber-600"}`}
          >
            <Star size={13} fill={starred ? "currentColor" : "none"} /> Starred
          </button>

          {/* Add Log */}
          <button
            onClick={openAdd}
            className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 transition-all"
          >
            <Plus size={14} /> Add Log
          </button>
        </div>
      </div>

      {/* ── Log list ── */}
      <div className="divide-y divide-slate-100 max-h-[650px] overflow-y-auto [scrollbar-width:thin]">
        {isLoading ? (
          <div className="flex flex-col items-center justify-center py-20 gap-3">
            <div className="w-7 h-7 border-[3px] border-blue-600 border-t-transparent rounded-full animate-spin" />
            <p className="text-sm text-slate-400 font-medium">Loading history…</p>
          </div>
        ) : isError ? (
          <div className="flex flex-col items-center justify-center py-16 text-red-400 gap-2">
            <AlertTriangle size={28} className="opacity-50" />
            <p className="text-sm font-semibold">Failed to load</p>
            <p className="text-xs text-slate-400">
              {(error as any)?.response?.data?.message || (error as Error)?.message || "Server error — check entity type and ID"}
            </p>
          </div>
        ) : logs.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-slate-400">
            <MessageSquare size={32} className="mb-3 opacity-30" />
            <p className="text-sm font-semibold">
              {hasFilter ? "No matching entries" : "No contact history yet"}
            </p>
            {!hasFilter && (
              <button
                onClick={openAdd}
                className="mt-3 text-blue-600 text-xs font-bold hover:underline"
              >
                Add the first log
              </button>
            )}
          </div>
        ) : (
          logs.map((log) => {
            const meta = TYPE_META[log.type || "note"] ?? TYPE_META.note;
            const Icon = meta.icon;
            const followUpOverdue = log.followUpDate && new Date(log.followUpDate) < new Date();

            return (
              <div
                key={log._id ?? log.id}
                className="px-6 py-5 hover:bg-slate-50/80 transition-colors group"
              >
                <div className="flex items-start gap-4">
                  <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${meta.bg} ${meta.color}`}>
                    <Icon size={18} />
                  </div>

                  <div className="flex-1 min-w-0">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex-1 min-w-0">
                        {/* Badges row */}
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className={`text-xs font-bold uppercase tracking-wider px-2 py-0.5 rounded-md ${meta.bg} ${meta.color}`}>
                            {meta.label}
                          </span>
                          {log.starred && (
                            <Star size={13} className="text-amber-500 fill-amber-500" />
                          )}
                          {log.isMassEmail && (
                            <span className="text-xs bg-blue-50 text-blue-600 font-bold px-1.5 py-0.5 rounded-md border border-blue-200">
                              Mass Email
                            </span>
                          )}
                        </div>

                        {/* Subject */}
                        <p className="text-sm font-bold text-slate-800 mt-2 leading-tight">{log.subject}</p>

                        {/* Notes */}
                        {log.notes && (
                          <p className="text-sm text-slate-500 mt-1.5 line-clamp-2 leading-relaxed">{log.notes}</p>
                        )}

                        {/* Outcome */}
                        {log.outcome && (
                          <div className="mt-2 flex items-start gap-1.5">
                            <Target size={11} className="text-green-500 shrink-0 mt-0.5" />
                            <p className="text-xs text-green-700 font-medium leading-relaxed">{log.outcome}</p>
                          </div>
                        )}

                        {/* Follow-up */}
                        {log.followUpDate && (
                          <div className={`mt-2 flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold w-fit
                            ${followUpOverdue
                              ? "bg-red-50 text-red-600 border border-red-200"
                              : "bg-amber-50 text-amber-700 border border-amber-200"}`}>
                            <CalendarCheck size={11} />
                            Follow-up: {fmtDate(log.followUpDate)}
                            {log.followUpNote && <span className="ml-1 opacity-75">— {log.followUpNote}</span>}
                            {followUpOverdue && <span className="ml-1 font-bold">OVERDUE</span>}
                          </div>
                        )}

                        {/* Meta */}
                        <div className="flex items-center gap-3 mt-2.5 flex-wrap">
                          <span className="text-xs text-slate-400 flex items-center gap-1.5">
                            <Clock size={12} />
                            {fmtDate(log.date)} {fmtTime(log.date, log.time)}
                          </span>
                          {log.createdBy && (
                            <span className="text-xs text-slate-400">
                              by <span className="font-semibold text-slate-600">{log.createdBy.name}</span>
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => toggleAccess(log._id ?? log.id ?? "")}
                            aria-label="View who has opened this communication"
                            aria-expanded={!!expandedAccess[log._id ?? log.id ?? ""]}
                            className="inline-flex items-center gap-1 rounded text-xs font-semibold text-slate-400 transition-colors hover:text-blue-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                          >
                            <Eye size={12} />
                            Accessed by {Array.isArray(log.readBy) ? log.readBy.length : 0}
                            {expandedAccess[log._id ?? log.id ?? ""] ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                          </button>
                        </div>

                        {expandedAccess[log._id ?? log.id ?? ""] && (
                          <div className="mt-2 rounded-xl border border-slate-100 bg-slate-50 px-3 py-2">
                            <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-400">Accessed by</p>
                            {(() => {
                              const rb = Array.isArray(log.readBy) ? [...log.readBy] : [];
                              if (rb.length === 0)
                                return <p className="text-xs text-slate-400">No one has opened this yet.</p>;
                              rb.sort((a: any, b: any) => new Date(b.readAt).getTime() - new Date(a.readAt).getTime());
                              return (
                                <ul className="space-y-1">
                                  {rb.map((r: any, i: number) => (
                                    <li key={i} className="flex items-center justify-between gap-3 text-xs">
                                      <span className="min-w-0 truncate font-medium text-slate-700">{r.userName || r.user}</span>
                                      <span className="shrink-0 text-slate-400">{fmtDate(r.readAt)} {fmtTime(r.readAt)}</span>
                                    </li>
                                  ))}
                                </ul>
                              );
                            })()}
                          </div>
                        )}
                      </div>

                      {/* Action buttons */}
                      <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                        <button
                          onClick={() => handleToggleStar(log._id ?? log.id ?? "")}
                          aria-label={log.starred ? "Unstar log" : "Star log"}
                          className={`w-8 h-8 rounded-lg flex items-center justify-center transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400
                            ${log.starred ? "text-amber-500 bg-amber-50" : "text-slate-400 hover:text-amber-500 hover:bg-amber-50"}`}
                        >
                          <Star size={14} fill={log.starred ? "currentColor" : "none"} />
                        </button>

                        <button
                          onClick={() => openEdit(log)}
                          className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-blue-600 hover:bg-blue-50 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                          aria-label="Edit log"
                          title="Edit log"
                        >
                          <Edit2 size={14} />
                        </button>

                        <button
                          onClick={() => handleDelete(log._id ?? log.id ?? "")}
                          className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-red-500 hover:bg-red-50 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                          aria-label="Delete log"
                          title="Delete log"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* ── Modal — key forces fresh mount every open ── */}
      {modalMode && (
        <LogModal
          key={modalKey}
          existing={modalMode === "edit" ? editingLog : null}
          onClose={closeModal}
          onSave={handleSave}
        />
      )}
    </div>
  );
}


