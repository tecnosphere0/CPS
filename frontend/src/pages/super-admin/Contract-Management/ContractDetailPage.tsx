import React, { useEffect, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  FileSignature, ArrowLeft, Eye, ChevronDown, FileText, Wrench, GraduationCap,
  Users as UsersIcon, History as HistoryIcon, Plus, X, Check, AlertCircle, ExternalLink, Info,
} from "lucide-react";
import {
  useContract, useUpdateContract, useContractDocuments, useAddContractDocument,
  useContractAdjustments, useAddContractAdjustment, useContractRequiredSkills,
  useSetContractRequiredSkills, useSuitableClinicians, useApproveRenewal,
} from "../../../hooks/useContracts";
import { contractService } from "../../../services/api/contractService";
import { useAppSelector } from "../../../hooks/redux";
import {
  CONTRACT_TAB_IDS, visibleContractTabsForRole, canEditContract, canApproveRenewal,
} from "../../../config/contractRoleVisibility";
import { fmtDate } from "../../../lib/formatters";
import { toast } from "sonner";

const DOC_TYPES = ["Signed Contract", "Variation", "Schedule", "Statement of Work", "NDA", "DPA", "Other"];
// Controlled Module 03 skills list (§10 pt8). Mirrors backend CONTRACT_REQUIRED_SKILLS.
const REQUIRED_SKILLS = [
  "COPD/Asthma", "Diabetes", "Hypertension/CVD", "Structured Medication Review",
  "Care Home / Ward Rounds", "Anticoagulation", "Minor Illness", "Women's Health",
  "Mental Health", "Frailty",
];
const ADJ_TYPES = ["increase", "decrease"];

const STATUS_STYLES: Record<string, string> = {
  draft: "bg-slate-50 text-slate-600 border-slate-200",
  active: "bg-emerald-50 text-emerald-700 border-emerald-200",
  renewing: "bg-indigo-50 text-indigo-700 border-indigo-200",
  renewal_due: "bg-amber-50 text-amber-700 border-amber-200",
  expired: "bg-red-50 text-red-700 border-red-200",
  terminated: "bg-slate-100 text-slate-500 border-slate-200",
};
// CON 03 (§6.1) canonical DocuSign status: pending | sent | signed | expired.
const DOCUSIGN_STYLES: Record<string, string> = {
  pending: "bg-slate-50 text-slate-500 border-slate-200",
  sent: "bg-blue-50 text-blue-700 border-blue-200",
  signed: "bg-emerald-50 text-emerald-700 border-emerald-200",
  expired: "bg-red-50 text-red-700 border-red-200",
};

const TABS = [
  { id: "details", label: "Details", icon: FileSignature },
  { id: "documents", label: "Documents", icon: FileText },
  { id: "adjustments", label: "Adjustments", icon: Wrench },
  { id: "skills", label: "Required Skills", icon: GraduationCap },
  { id: "clinicians", label: "Clinicians", icon: UsersIcon },
  { id: "history", label: "History", icon: HistoryIcon },
];

const Spinner = () => <div className="w-8 h-8 border-[3px] border-blue-600 border-t-transparent rounded-full animate-spin" />;

const Field = ({ label, value }: { label: string; value: React.ReactNode }) => (
  <div>
    <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400 mb-1">{label}</p>
    <div className="text-sm font-semibold text-slate-700">{value ?? "—"}</div>
  </div>
);

/* ══════════ DETAILS ══════════ */
function DetailsPanel({ contract, canEdit, onStatusChange }: { contract: any; canEdit: boolean; onStatusChange: (s: string) => void }) {
  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-sm">
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 sm:gap-5">
          <Field label="Client" value={contract.clientName} />
          <Field label="Client Type" value={contract.clientType} />
          <Field label="Contract Type" value={contract.contractType} />
          <Field label="Service" value={contract.service} />
          <Field label="Start" value={fmtDate(contract.startDate)} />
          <Field label="End" value={fmtDate(contract.endDate)} />
          <Field label="Renewal Date" value={fmtDate(contract.renewalDate)} />
          <Field label="Renewal Term" value={contract.renewalTermMonths ? `${contract.renewalTermMonths} mo` : "—"} />
          <Field label="Auto-renew" value={contract.autoRenew ? "Yes" : "No"} />
          <Field label="Contract Value" value={contract.money?.contractValueFormatted || "—"} />
          <Field label="Annual Value" value={contract.money?.annualValueFormatted || "—"} />
          <Field label="Hourly Rate" value={contract.money?.hourlyRateFormatted || "—"} />
          <Field label="Spend to Date" value={contract.money?.spendToDateFormatted || "—"} />
          <Field label="Responsible Ops Manager" value={contract.responsibleOpsManager || "—"} />
          <Field label="New business / renewal" value={contract.newBusinessOrRenewal === "renewal" ? "Renewal" : "New business"} />
          <Field label="Reason Won" value={contract.reasonWon || "—"} />
        </div>
      </div>

      {/* Status + DocuSign */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
          <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400 mb-2">Status</p>
          {canEdit ? (
            <>
              <select
                value={contract.status}
                onChange={(e) => onStatusChange(e.target.value)}
                className="w-full appearance-none bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-sm font-semibold text-slate-700 focus:outline-none focus:border-blue-400 focus:bg-white cursor-pointer"
              >
                {Object.keys(STATUS_STYLES).map((s) => <option key={s} value={s}>{s.replace("_", " ")}</option>)}
              </select>
              <p className="mt-2 text-[11px] text-amber-600 flex items-start gap-1">
                <Info size={12} className="mt-0.5 shrink-0" />
                Manual status change. Automatic date-driven transitions (active→expired / renewing) arrive in a later step (A-pt12, pending CPS).
              </p>
            </>
          ) : (
            <span className={`inline-flex px-2.5 py-1 rounded-lg text-[11px] font-bold uppercase tracking-wider border ${STATUS_STYLES[contract.status] || ""}`}>
              {String(contract.status || "—").replace("_", " ")}
            </span>
          )}
        </div>
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
          <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400 mb-2">DocuSign (read-only · CON 03)</p>
          <span className={`inline-flex px-2.5 py-1 rounded-lg text-[11px] font-bold uppercase tracking-wider border ${DOCUSIGN_STYLES[contract.docusignStatus] || DOCUSIGN_STYLES.pending}`}>
            {contract.docusignStatus || "pending"}
          </span>
          <p className="mt-2 text-[11px] text-slate-400">Signing integration is a later step; status shown for reference only.</p>
        </div>
      </div>
    </div>
  );
}

/* ══════════ DOCUMENTS ══════════ */
function DocumentsPanel({ id, canEdit }: { id: string; canEdit: boolean }) {
  const { data, isLoading } = useContractDocuments(id);
  const addM = useAddContractDocument(id);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ docName: "", docType: "Signed Contract", fileUrl: "", fileName: "" });
  const docs = data?.documents || [];

  const openDoc = async (d: any) => {
    try { await contractService.logDocumentAccess(id, d._id || d.documentId || d.docName, { documentName: d.docName }); } catch { /* access log is best-effort */ }
    if (d.fileUrl) window.open(d.fileUrl, "_blank", "noopener");
    else toast.info("No file URL on this document");
  };

  const save = async () => {
    if (!form.docName.trim()) { toast.error("Document name is required"); return; }
    try { await addM.mutateAsync(form); toast.success("Document added"); setOpen(false); setForm({ docName: "", docType: "Signed Contract", fileUrl: "", fileName: "" }); }
    catch (e: any) { toast.error(e?.response?.data?.message || "Failed to add document"); }
  };

  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm">
      <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
        <h3 className="text-sm font-bold text-slate-700">Document Repository</h3>
        {canEdit && (
          <button onClick={() => setOpen(true)} className="h-8 px-3 rounded-lg bg-blue-600 text-white text-xs font-bold inline-flex items-center gap-1.5 hover:bg-blue-700">
            <Plus size={13} /> Add
          </button>
        )}
      </div>
      {isLoading ? (
        <div className="py-12 flex justify-center"><Spinner /></div>
      ) : docs.length === 0 ? (
        <div className="py-12 text-center text-sm text-slate-400">No documents yet.</div>
      ) : (
        <div className="w-full overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead><tr className="border-b border-slate-100 bg-slate-50/60">
              {["Name", "Type", "Status", "Expiry", ""].map((h) => <th key={h} className="px-5 py-3 text-left text-[10px] font-bold uppercase tracking-wider text-slate-400 whitespace-nowrap">{h}</th>)}
            </tr></thead>
            <tbody>
              {docs.map((d: any) => (
                <tr key={d._id || d.docName} className="border-b border-slate-50 last:border-0">
                  <td className="px-5 py-3 font-semibold text-slate-700">{d.docName}</td>
                  <td className="px-5 py-3 text-slate-600 whitespace-nowrap">{d.docType || "—"}</td>
                  <td className="px-5 py-3 text-slate-600 whitespace-nowrap">{d.status || "—"}</td>
                  <td className="px-5 py-3 text-slate-600 whitespace-nowrap">{d.expiryDate ? fmtDate(d.expiryDate) : "—"}</td>
                  <td className="px-5 py-3 text-right">
                    <button onClick={() => openDoc(d)} className="h-8 px-2.5 rounded-lg border border-blue-200 bg-blue-50 text-blue-600 text-xs font-bold inline-flex items-center gap-1 hover:bg-blue-100">
                      <ExternalLink size={12} /> Open
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {open && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
          <div className="bg-white w-full max-w-md rounded-2xl shadow-2xl border border-slate-200">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
              <h3 className="text-sm font-bold text-slate-800">Add Document</h3>
              <button onClick={() => setOpen(false)} className="text-slate-400 hover:text-slate-600"><X size={18} /></button>
            </div>
            <div className="px-5 py-5 space-y-3">
              <input value={form.docName} onChange={(e) => setForm({ ...form, docName: e.target.value })} placeholder="Document name" className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-sm" />
              <select value={form.docType} onChange={(e) => setForm({ ...form, docType: e.target.value })} className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-sm">
                {DOC_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
              <input value={form.fileUrl} onChange={(e) => setForm({ ...form, fileUrl: e.target.value })} placeholder="File URL (optional)" className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-sm" />
              <input value={form.fileName} onChange={(e) => setForm({ ...form, fileName: e.target.value })} placeholder="File name (e.g. contract.pdf)" className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-sm" />
            </div>
            <div className="flex gap-3 px-5 py-4 border-t border-slate-100">
              <button onClick={() => setOpen(false)} className="flex-1 px-4 py-2.5 rounded-xl border border-slate-200 text-sm font-bold text-slate-600">Cancel</button>
              <button onClick={save} className="flex-1 px-4 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-bold inline-flex items-center justify-center gap-2"><Check size={15} /> Save</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ══════════ ADJUSTMENTS ══════════ */
function AdjustmentsPanel({ id, canEdit }: { id: string; canEdit: boolean }) {
  const { data, isLoading } = useContractAdjustments(id);
  const addM = useAddContractAdjustment(id);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ type: "increase", basis: "value", amount: "", reason: "", startDate: "", endDate: "" });
  const adjustments = data?.adjustments || [];

  const save = async () => {
    if (form.amount === "") { toast.error("A change amount is required"); return; }
    // §10 pt7 — submit either a value change (£) or a change in hours per week.
    const changeField = form.basis === "value"
      ? { valueChange: Number(form.amount) }
      : { hoursPerWeekChange: Number(form.amount) };
    try {
      await addM.mutateAsync({ type: form.type, ...changeField, reason: form.reason, startDate: form.startDate || null, endDate: form.endDate || null });
      toast.success("Adjustment recorded");
      setOpen(false); setForm({ type: "increase", basis: "value", amount: "", reason: "", startDate: "", endDate: "" });
    } catch (e: any) { toast.error(e?.response?.data?.message || "Failed to record adjustment"); }
  };

  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm">
      <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
        <div>
          <h3 className="text-sm font-bold text-slate-700">Mid-contract Adjustments</h3>
          <p className="text-[11px] text-slate-400">Each adjustment is a separate record; the base contract is unchanged (CON 06).</p>
        </div>
        {canEdit && (
          <button onClick={() => setOpen(true)} className="h-8 px-3 rounded-lg bg-blue-600 text-white text-xs font-bold inline-flex items-center gap-1.5 hover:bg-blue-700">
            <Plus size={13} /> Add
          </button>
        )}
      </div>
      {isLoading ? (
        <div className="py-12 flex justify-center"><Spinner /></div>
      ) : adjustments.length === 0 ? (
        <div className="py-12 text-center text-sm text-slate-400">No adjustments recorded.</div>
      ) : (
        <div className="w-full overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead><tr className="border-b border-slate-100 bg-slate-50/60">
              {["Type", "Change", "Start", "End", "Reason"].map((h) => <th key={h} className="px-5 py-3 text-left text-[10px] font-bold uppercase tracking-wider text-slate-400 whitespace-nowrap">{h}</th>)}
            </tr></thead>
            <tbody>
              {adjustments.map((a: any) => (
                <tr key={a._id} className="border-b border-slate-50 last:border-0">
                  <td className="px-5 py-3 font-semibold text-slate-700 capitalize">{a.type}</td>
                  <td className="px-5 py-3 text-slate-700 whitespace-nowrap">{a.valueChangePence != null ? `£${((a.valueChangePence || 0) / 100).toLocaleString("en-GB", { minimumFractionDigits: 2 })}` : a.hoursPerWeekChange != null ? `${a.hoursPerWeekChange} hrs/wk` : "—"}</td>
                  <td className="px-5 py-3 text-slate-600 whitespace-nowrap">{a.startDate ? fmtDate(a.startDate) : "—"}</td>
                  <td className="px-5 py-3 text-slate-600 whitespace-nowrap">{a.endDate ? fmtDate(a.endDate) : "—"}</td>
                  <td className="px-5 py-3 text-slate-600">{a.reason || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {open && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
          <div className="bg-white w-full max-w-md rounded-2xl shadow-2xl border border-slate-200">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
              <h3 className="text-sm font-bold text-slate-800">Record Adjustment</h3>
              <button onClick={() => setOpen(false)} className="text-slate-400 hover:text-slate-600"><X size={18} /></button>
            </div>
            <div className="px-5 py-5 space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })} className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-sm capitalize">
                  {ADJ_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
                <select value={form.basis} onChange={(e) => setForm({ ...form, basis: e.target.value })} className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-sm">
                  <option value="value">Value (£)</option>
                  <option value="hours">Hours per week</option>
                </select>
              </div>
              <input type="number" step="0.01" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} placeholder={form.basis === "value" ? "Change in value (£)" : "Change in hours/week"} className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-sm" />
              <div className="grid grid-cols-2 gap-3">
                <input type="date" value={form.startDate} onChange={(e) => setForm({ ...form, startDate: e.target.value })} className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-sm" />
                <input type="date" value={form.endDate} onChange={(e) => setForm({ ...form, endDate: e.target.value })} className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-sm" />
              </div>
              <textarea value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="Reason" rows={2} className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-sm" />
            </div>
            <div className="flex gap-3 px-5 py-4 border-t border-slate-100">
              <button onClick={() => setOpen(false)} className="flex-1 px-4 py-2.5 rounded-xl border border-slate-200 text-sm font-bold text-slate-600">Cancel</button>
              <button onClick={save} className="flex-1 px-4 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-bold inline-flex items-center justify-center gap-2"><Check size={15} /> Save</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ══════════ REQUIRED SKILLS ══════════ */
function SkillsPanel({ id, canEdit }: { id: string; canEdit: boolean }) {
  const { data, isLoading } = useContractRequiredSkills(id);
  const setM = useSetContractRequiredSkills(id);
  const [editing, setEditing] = useState(false);
  const [skills, setSkills] = useState<any[]>([]);

  useEffect(() => { if (data?.requiredSkills) setSkills(data.requiredSkills); }, [data]);

  const addRow = () => setSkills((s) => [...s, { skill: REQUIRED_SKILLS[0], minExperienceYears: 0, clinicianType: "" }]);
  const update = (i: number, patch: any) => setSkills((s) => s.map((row, idx) => (idx === i ? { ...row, ...patch } : row)));
  const remove = (i: number) => setSkills((s) => s.filter((_, idx) => idx !== i));

  const save = async () => {
    const clean = skills
      .filter((s) => s.skill && REQUIRED_SKILLS.includes(s.skill))
      .map((s) => ({
        skill: s.skill,
        minExperienceYears: Number(s.minExperienceYears) || 0,
        ...(s.clinicianType && s.clinicianType.trim() ? { clinicianType: s.clinicianType.trim() } : {}),
      }));
    try { await setM.mutateAsync({ requiredSkills: clean }); toast.success("Required skills updated"); setEditing(false); }
    catch (e: any) { toast.error(e?.response?.data?.message || "Failed to save skills"); }
  };

  if (isLoading) return <div className="py-12 flex justify-center"><Spinner /></div>;
  const current = data?.requiredSkills || [];

  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm">
      <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
        <div>
          <h3 className="text-sm font-bold text-slate-700">Required Skills & Experience</h3>
          <p className="text-[11px] text-slate-400">Controlled skill + minimum years (+ optional clinician type) — §10 pt8.</p>
        </div>
        {canEdit && !editing && (
          <button onClick={() => { setSkills(current.length ? current : []); setEditing(true); }} className="h-8 px-3 rounded-lg border border-slate-200 text-slate-600 text-xs font-bold hover:bg-slate-50">Edit</button>
        )}
      </div>

      {!editing ? (
        current.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-400">No required skills set.</div>
        ) : (
          <div className="p-5 flex flex-wrap gap-2">
            {current.map((s: any, i: number) => (
              <span key={i} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-50 border border-slate-200 text-sm text-slate-700">
                <span className="font-semibold">{s.skill}</span>
                <span className="text-xs text-slate-400">min {s.minExperienceYears || 0}y{s.clinicianType ? ` · ${s.clinicianType}` : ""}</span>
              </span>
            ))}
          </div>
        )
      ) : (
        <div className="p-5 space-y-3">
          {skills.map((s, i) => (
            <div key={i} className="grid grid-cols-12 gap-2 items-center">
              <select value={s.skill} onChange={(e) => update(i, { skill: e.target.value })} className="col-span-5 bg-slate-50 border border-slate-200 rounded-lg px-2 py-2 text-sm">
                {REQUIRED_SKILLS.map((k) => <option key={k} value={k}>{k}</option>)}
              </select>
              <input type="number" min="0" value={s.minExperienceYears ?? 0} onChange={(e) => update(i, { minExperienceYears: e.target.value })} placeholder="Min yrs" className="col-span-3 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-sm" />
              <input value={s.clinicianType || ""} onChange={(e) => update(i, { clinicianType: e.target.value })} placeholder="Clinician type (optional)" className="col-span-3 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-sm" />
              <button onClick={() => remove(i)} className="col-span-1 h-8 w-8 rounded-lg bg-red-50 border border-red-200 text-red-500 inline-flex items-center justify-center"><X size={13} /></button>
            </div>
          ))}
          <button onClick={addRow} className="text-xs font-bold text-blue-600 inline-flex items-center gap-1"><Plus size={12} /> Add skill</button>
          <div className="flex gap-3 pt-2">
            <button onClick={() => setEditing(false)} className="flex-1 px-4 py-2.5 rounded-xl border border-slate-200 text-sm font-bold text-slate-600">Cancel</button>
            <button onClick={save} className="flex-1 px-4 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-bold inline-flex items-center justify-center gap-2"><Check size={15} /> Save</button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ══════════ CLINICIANS (CON 08 — suitability matching) ══════════ */
function CliniciansPanel({ id }: { id: string }) {
  const { data, isLoading } = useSuitableClinicians(id);
  if (isLoading) return <div className="py-12 flex justify-center"><Spinner /></div>;
  const skills = data?.requiredSkills || [];
  const suitable = data?.suitable || [];
  const gaps = data?.gaps || [];
  const assigned = data?.assignedClinicians || [];
  return (
    <div className="space-y-4">
      {/* Experience-matching limitation (NOT fabricated) */}
      <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-semibold text-amber-700 flex items-start gap-2">
        <Info size={14} className="mt-0.5 shrink-0" />
        Matching is on skill-name presence only. Required minimum experience (years) is not matched yet — Module 03 has no structured clinician experience field (§10 pt8). Restricted clinicians are hard-blocked (§10 rule 07).
      </div>

      {/* Required skills */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
        <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400 mb-2">Required Skills</p>
        {skills.length === 0 ? (
          <p className="text-sm text-slate-400">No required skills set — add them in the Required Skills tab.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {skills.map((s: any, i: number) => (
              <span key={i} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-50 border border-slate-200 text-sm text-slate-700">
                <span className="font-semibold">{s.skill}</span>
                <span className="text-xs text-slate-400">min {s.minExperienceYears || 0}y{s.clinicianType ? ` · ${s.clinicianType}` : ""}</span>
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Coverage gaps (A-pt9) */}
      {gaps.length > 0 && (
        <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 shadow-sm">
          <p className="text-[10px] font-bold uppercase tracking-widest text-red-500 mb-2 flex items-center gap-1.5"><AlertCircle size={12} /> Unfilled skill gaps</p>
          <div className="flex flex-wrap gap-2">
            {gaps.map((g: string, i: number) => (
              <span key={i} className="inline-flex px-2.5 py-1 rounded-lg bg-white border border-red-200 text-xs font-semibold text-red-600">{g}</span>
            ))}
          </div>
        </div>
      )}

      {/* Suitable clinicians */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm">
        <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400 px-5 pt-5 pb-2">
          Suitable Clinicians{suitable.length ? ` (${suitable.length})` : ""}
        </p>
        {suitable.length === 0 ? (
          <p className="px-5 pb-5 text-sm text-slate-400">No non-restricted clinician matches a required skill.</p>
        ) : (
          <div className="w-full overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead><tr className="border-b border-slate-100 bg-slate-50/60">
                {["Clinician", "Type", "Status", "Matched skills", "Missing", ""].map((h) => <th key={h} className="px-5 py-3 text-left text-[10px] font-bold uppercase tracking-wider text-slate-400 whitespace-nowrap">{h}</th>)}
              </tr></thead>
              <tbody>
                {suitable.map((c: any) => (
                  <tr key={c.clinicianId} className="border-b border-slate-50 last:border-0">
                    <td className="px-5 py-3 font-semibold text-slate-700 whitespace-nowrap">{c.fullName || "—"}</td>
                    <td className="px-5 py-3 text-slate-600 whitespace-nowrap">{c.clinicianType || "—"}</td>
                    <td className="px-5 py-3 text-slate-600 whitespace-nowrap capitalize">{c.status || "—"}</td>
                    <td className="px-5 py-3 text-slate-700">{(c.matchedSkills || []).join(", ") || "—"}</td>
                    <td className="px-5 py-3 text-slate-400">{(c.missingSkills || []).join(", ") || "—"}</td>
                    <td className="px-5 py-3 text-right">
                      {c.fullMatch && <span className="inline-flex px-2 py-0.5 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold uppercase tracking-wider">Full match</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Assigned clinicians (A-pt10 manual) */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
        <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400 mb-2">Assigned Clinicians</p>
        {assigned.length === 0 ? (
          <p className="text-sm text-slate-400">None assigned yet. Assignment is manual now; booking-driven assignment arrives with Module 05.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {assigned.map((a: any, i: number) => (
              <span key={i} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-50 border border-slate-200 text-sm text-slate-700">
                <span className="font-semibold">{a.name || a.clinicianId}</span>
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/* ══════════ HISTORY (CON 11) ══════════ */
function HistoryPanel({ id }: { id: string }) {
  const { data: adjData, isLoading: la } = useContractAdjustments(id);
  const { data: docData, isLoading: ld } = useContractDocuments(id);
  if (la || ld) return <div className="py-12 flex justify-center"><Spinner /></div>;

  const events = [
    ...((adjData?.adjustments || []).map((a: any) => ({ when: a.createdAt || a.startDate, kind: "Adjustment", text: `${a.type} (${a.valueChangePence != null ? "value" : "hours/week"})${a.reason ? ` — ${a.reason}` : ""}` }))),
    ...((docData?.documents || []).map((d: any) => ({ when: d.uploadedAt, kind: "Document", text: `${d.docName} added` }))),
  ].filter((e) => e.when).sort((a, b) => new Date(b.when).getTime() - new Date(a.when).getTime());

  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5">
      <p className="text-[11px] text-slate-400 mb-4">Change history from adjustments and documents. Contract events are also recorded in the client's contact history (CON 11).</p>
      {events.length === 0 ? (
        <div className="py-8 text-center text-sm text-slate-400">No change events yet.</div>
      ) : (
        <ul className="space-y-3">
          {events.map((e, i) => (
            <li key={i} className="flex items-start gap-3">
              <span className="mt-1 w-2 h-2 rounded-full bg-blue-500 shrink-0" />
              <div>
                <p className="text-sm font-semibold text-slate-700">{e.kind}: <span className="font-normal">{e.text}</span></p>
                <p className="text-xs text-slate-400">{fmtDate(e.when)}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ══════════ MAIN ══════════ */
export default function ContractDetailPage() {
  const { id = "" } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const user = useAppSelector((s: any) => s.auth?.user);
  const role = user?.role || "";
  const userId = user?._id || user?.id || "";

  const [activeTab, setActiveTab] = useState("details");
  const [mobileTabOpen, setMobileTabOpen] = useState(false);

  const { data, isLoading, isError } = useContract(id);
  const updateM = useUpdateContract();
  const approveRenewalM = useApproveRenewal(id);

  useEffect(() => {
    const raw = searchParams.get("tab");
    setActiveTab(raw && CONTRACT_TAB_IDS.includes(raw as any) ? raw : "details");
  }, [id, searchParams]);

  if (isLoading) return <div className="min-h-[60vh] flex items-center justify-center"><Spinner /></div>;

  if (isError || !data?.contract) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center">
        <FileSignature size={32} className="mx-auto mb-3 text-slate-300" />
        <p className="text-sm font-bold text-slate-700">Contract not found.</p>
        <button onClick={() => navigate("/dashboard/contracts")} className="mt-4 px-4 py-2 rounded-xl bg-blue-600 text-white text-sm font-bold inline-flex items-center gap-1.5">
          <ArrowLeft size={13} /> Back to list
        </button>
      </div>
    );
  }

  const contract = data.contract;
  const canEdit = canEditContract(role, contract, userId);
  // FIX 5 (CON 04) — director + super_admin only, and only while the contract is `renewing`.
  const canApprove = canApproveRenewal(role, contract);
  const visibleTabs = TABS.filter((t) => visibleContractTabsForRole(role, CONTRACT_TAB_IDS as string[]).includes(t.id));
  const activeTabMeta = TABS.find((t) => t.id === activeTab) || TABS[0];

  const changeStatus = async (status: string) => {
    try { await updateM.mutateAsync({ id, data: { status } }); toast.success("Status updated"); }
    catch (e: any) { toast.error(e?.response?.data?.message || "Failed to update status"); }
  };

  const approveRenewal = async () => {
    try {
      await approveRenewalM.mutateAsync({});
      toast.success("Renewal approved and sent for signature");
    } catch (e: any) {
      toast.error(e?.response?.data?.message || "Failed to approve renewal");
    }
  };

  const changeTab = (t: string) => { setActiveTab(t); setMobileTabOpen(false); };

  const renderActive = () => {
    switch (activeTab) {
      case "details": return <DetailsPanel contract={contract} canEdit={canEdit} onStatusChange={changeStatus} />;
      case "documents": return <DocumentsPanel id={id} canEdit={canEdit} />;
      case "adjustments": return <AdjustmentsPanel id={id} canEdit={canEdit} />;
      case "skills": return <SkillsPanel id={id} canEdit={canEdit} />;
      case "clinicians": return <CliniciansPanel id={id} />;
      case "history": return <HistoryPanel id={id} />;
      default: return null;
    }
  };

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Top bar */}
      <div className="flex items-center justify-between gap-3">
        <button onClick={() => navigate("/dashboard/contracts")} className="h-9 lg:h-10 px-3 lg:px-4 rounded-xl border border-slate-200 bg-white text-slate-600 text-sm font-semibold hover:bg-slate-50 inline-flex items-center gap-1.5 transition-all shadow-sm">
          <ArrowLeft size={14} /> <span className="hidden sm:inline">Contracts</span>
        </button>
        <div className="flex items-center gap-2">
          {canApprove && (
            <button
              onClick={approveRenewal}
              disabled={approveRenewalM.isPending}
              data-testid="approve-renewal-btn"
              className="h-9 lg:h-10 px-3 lg:px-4 rounded-xl bg-emerald-600 text-white text-sm font-bold hover:bg-emerald-700 disabled:opacity-60 inline-flex items-center gap-1.5 transition-all shadow-sm"
            >
              <Check size={14} /> <span className="hidden sm:inline">{approveRenewalM.isPending ? "Approving…" : "Approve renewal"}</span>
            </button>
          )}
          <div className="flex items-center gap-2 text-xs lg:text-sm text-slate-400 bg-white border border-slate-200 rounded-xl px-3 lg:px-4 py-2 shadow-sm">
            <Eye size={12} /> <span>Viewing as</span> <span className="font-bold text-slate-600 capitalize">{role || "user"}</span>
          </div>
        </div>
      </div>

      {/* Header card */}
      <div className="relative bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-sm">
        <div className="h-1 bg-gradient-to-r from-blue-500 via-indigo-500 to-violet-500" />
        <div className="p-5 sm:p-6">
          <div className="flex items-start gap-4">
            <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl bg-gradient-to-br from-blue-500 to-indigo-600 flex items-center justify-center shadow-lg shadow-blue-200/60 shrink-0">
              <FileSignature size={24} className="text-white" />
            </div>
            <div className="min-w-0 flex-1">
              <h1 className="text-xl sm:text-2xl font-extrabold text-slate-800 leading-tight break-words">{contract.title || "—"}</h1>
              <div className="flex flex-wrap items-center gap-1.5 mt-2.5">
                <span className="inline-flex px-2.5 py-1 rounded-lg text-[11px] font-bold uppercase tracking-wider border bg-slate-50 text-slate-600 border-slate-200">{contract.contractType}</span>
                <span className={`inline-flex px-2.5 py-1 rounded-lg text-[11px] font-bold uppercase tracking-wider border ${STATUS_STYLES[contract.status] || ""}`}>{String(contract.status || "").replace("_", " ")}</span>
                <span className="text-xs text-slate-400">{contract.clientName} · {contract.clientType}</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Mobile tab dropdown */}
      <div className="sm:hidden relative">
        <button onClick={() => setMobileTabOpen(!mobileTabOpen)} className="w-full min-h-11 bg-white border border-slate-200 rounded-2xl px-4 py-3 flex items-center justify-between gap-3 shadow-sm">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-blue-600 flex items-center justify-center"><activeTabMeta.icon size={14} className="text-white" /></div>
            <span className="text-sm font-bold text-slate-800">{activeTabMeta.label}</span>
          </div>
          <ChevronDown size={16} className={`text-slate-400 transition-transform ${mobileTabOpen ? "rotate-180" : ""}`} />
        </button>
        {mobileTabOpen && (
          <div className="absolute top-full left-0 right-0 mt-1.5 bg-white border border-slate-200 rounded-2xl shadow-xl z-30 overflow-hidden">
            {visibleTabs.map((t, i) => {
              const Icon = t.icon; const active = activeTab === t.id;
              return (
                <button key={t.id} onClick={() => changeTab(t.id)} className={`w-full min-h-11 flex items-center gap-3 px-4 py-3 text-sm font-semibold text-left ${active ? "bg-blue-50 text-blue-700" : "text-slate-600 hover:bg-slate-50"} ${i > 0 ? "border-t border-slate-100" : ""}`}>
                  <div className={`w-7 h-7 rounded-lg flex items-center justify-center ${active ? "bg-blue-600" : "bg-slate-100"}`}><Icon size={14} className={active ? "text-white" : "text-slate-500"} /></div>
                  {t.label}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Desktop tab strip */}
      <div className="hidden sm:block">
        <div className="bg-white rounded-2xl border border-slate-200 px-3 py-2.5 lg:px-4 shadow-sm">
          <div className="flex flex-wrap gap-1 lg:gap-1.5">
            {visibleTabs.map((t) => {
              const Icon = t.icon; const active = activeTab === t.id;
              return (
                <button key={t.id} onClick={() => changeTab(t.id)} className={`flex items-center gap-1.5 lg:gap-2 px-3 lg:px-4 py-2.5 min-h-11 sm:min-h-9 rounded-xl text-xs lg:text-sm font-bold transition-all ${active ? "bg-blue-600 text-white shadow-sm shadow-blue-200" : "text-slate-500 hover:bg-slate-50 hover:text-slate-700"}`}>
                  <Icon size={13} /> {t.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="pb-8">{renderActive()}</div>
    </div>
  );
}
