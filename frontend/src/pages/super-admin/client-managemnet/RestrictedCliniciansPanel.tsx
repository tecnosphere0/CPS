import React, { useState } from "react";
import { AlertTriangle, Plus, Trash2, UserX } from "lucide-react";
import { toast } from "sonner";
import { ModalShell } from "../../../components/ui/ModalShell";
import { useConfirm } from "../../../contexts/ConfirmContext";
import { useClinicians } from "../../../hooks/useClinicians";
import { fmtDate } from "../../../lib/formatters";
import { restrictableClinicians, type ClinicianOption, type RestrictedEntry } from "../../../lib/restrictedClinicians";
import { Btn, Spinner } from "../Clinician-Management/panels/shared";

/** The "Restricted" tab of a PCN and of a practice (CLN 12). */

const LABEL = "text-xs font-bold text-slate-500 uppercase tracking-wider mb-1.5 block";
const FIELD = "w-full px-3 py-2.5 rounded-xl border border-slate-200 text-sm bg-slate-50 focus:outline-none focus:border-red-400 transition-all";

export const RestrictedRow = ({ entry, onRemove }: { entry: RestrictedEntry; onRemove: () => void }) => (
  <div className="bg-white rounded-2xl border border-red-100 p-4 flex items-center gap-4">
    <div className="w-10 h-10 rounded-xl bg-red-50 flex items-center justify-center shrink-0"><UserX size={17} className="text-red-500" /></div>
    <div className="min-w-0 flex-1 break-words">
      <p className="text-[15px] font-bold text-slate-800">{entry.name}</p>
      <p className="text-xs text-slate-500 mt-0.5">{[entry.email, entry.role].filter(Boolean).join(" · ")}</p>
      <p className="text-xs text-red-600 mt-1">Reason: {entry.reason || "not recorded"}</p>
      <p className="text-xs text-slate-500 mt-0.5">Restricted on: {entry.restrictedOn ? fmtDate(entry.restrictedOn) : "not recorded"}</p>
    </div>
    <button
      type="button"
      onClick={onRemove}
      aria-label={`Remove the restriction for ${entry.name}`}
      className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-bold text-red-600 hover:bg-red-50 border border-red-200 shrink-0"
    >
      <Trash2 size={11} /> Remove
    </button>
  </div>
);

interface AddModalProps {
  options: ClinicianOption[];
  client: string;
  onClose: () => void;
  onAdd: (clinicianId: string, reason: string) => Promise<void>;
}

const AddModal = ({ options, client, onClose, onAdd }: AddModalProps) => {
  const [picked, setPicked] = useState("");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    try {
      await onAdd(picked, reason.trim());
      onClose();
    } catch (e: any) {
      toast.error(e.message);
      setSaving(false);
    }
  };

  return (
    <ModalShell
      title="Add Restricted Clinician"
      onClose={onClose}
      footer={
        <>
          <Btn variant="ghost" cls="flex-1" onClick={onClose}>Cancel</Btn>
          <Btn variant="danger" cls="flex-1" onClick={save} disabled={saving || !picked || !reason.trim()}>
            {saving ? <Spinner /> : <UserX size={14} />} Flag as Restricted
          </Btn>
        </>
      }
    >
      <div>
        <label htmlFor="restricted-clinician" className={LABEL}>Clinician *</label>
        <select id="restricted-clinician" value={picked} onChange={(e) => setPicked(e.target.value)} className={FIELD}>
          <option value="">Select a clinician…</option>
          {options.map((o) => <option key={o.id} value={o.id}>{o.name}{o.type ? ` · ${o.type}` : ""}</option>)}
        </select>
        {options.length === 0 && <p className="text-xs text-amber-700 mt-1.5">No clinicians available to restrict.</p>}
      </div>
      <div>
        <label htmlFor="restricted-reason" className={LABEL}>Reason *</label>
        <textarea id="restricted-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={3} className={FIELD} />
        <p className="text-xs text-slate-500 mt-2 leading-relaxed">
          The reason is saved with today's date. Restricting a clinician flags them as unsuitable for this {client}, blocks their bookings, and syncs the flag to their clinician record.
        </p>
      </div>
    </ModalShell>
  );
};

interface RestrictedCliniciansPanelProps {
  restricted: RestrictedEntry[];
  /** What the client is called in the texts: "Client" or "surgery". */
  client: string;
  intro: string;
  /** Saves the whole list; `reason` is for the clinician who is new on it. */
  onSave: (clinicianIds: string[], reason?: string) => Promise<unknown>;
}

export default function RestrictedCliniciansPanel({ restricted, client, intro, onSave }: RestrictedCliniciansPanelProps) {
  const confirm = useConfirm();
  const { data } = useClinicians({ active: true });
  const [adding, setAdding] = useState(false);
  const ids = restricted.map((entry) => entry._id);

  const add = async (clinicianId: string, reason: string) => {
    await onSave([...ids, clinicianId], reason);
    toast.success(`Clinician restricted for this ${client}.`);
  };
  const remove = async (entry: RestrictedEntry) => {
    if (!await confirm({ title: "Remove Restriction", description: `Remove restriction for "${entry.name}"? They will no longer be blocked from bookings at this ${client}.` })) return;
    try { await onSave(ids.filter((id) => id !== entry._id)); }
    catch (e: any) { toast.error(e.message); }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="bg-red-50 border border-red-200 rounded-2xl p-4 flex items-start gap-3 flex-1 min-w-[260px]">
          <AlertTriangle size={16} className="text-red-500 shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-bold text-red-700">Restricted / Unsuitable Clinicians</p>
            <p className="text-xs text-red-600 mt-0.5 leading-relaxed">{intro}</p>
          </div>
        </div>
        <Btn variant="danger" size="sm" onClick={() => setAdding(true)}><Plus size={13} /> Add Restriction</Btn>
      </div>
      {restricted.length === 0 ? (
        <div className="bg-slate-50 rounded-2xl border border-dashed border-slate-200 py-14 flex flex-col items-center text-slate-400 gap-3">
          <UserX size={32} className="opacity-40" /><p className="font-semibold">No restricted clinicians</p>
        </div>
      ) : (
        <div className="grid gap-2.5">
          {restricted.map((entry) => <RestrictedRow key={entry._id} entry={entry} onRemove={() => remove(entry)} />)}
        </div>
      )}
      {adding && <AddModal options={restrictableClinicians(data?.clinicians, restricted)} client={client} onClose={() => setAdding(false)} onAdd={add} />}
    </div>
  );
}
