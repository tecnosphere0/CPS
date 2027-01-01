import { useState } from "react";
import { Check } from "lucide-react";
import { useSetSessionRag, useSetSessionStatus } from "../../hooks/useClinicianSupervision";
import { RAG_COLOURS, sessionTitle, statusesFor } from "../../config/training";
import { ukToday } from "../../lib/training";
import { Btn, FormField, Spinner } from "../../pages/super-admin/Clinician-Management/panels/shared";
import { ModalShell } from "../ui/ModalShell";
import { attempt } from "./parts";

export interface SessionChoice { kind: "status" | "rag"; session: any }

/** "Mark as" and "Change RAG": one choice and a reason. */
export default function SessionChoiceModal({ clinicianId, kind, session, onClose }: SessionChoice & { clinicianId: string; onClose: () => void }) {
  const [value, setValue] = useState<string>((kind === "rag" ? session.ragStatus : session.status) || "");
  const [reason, setReason] = useState("");
  const [resetRag, setResetRag] = useState(false);
  const byHand = kind === "status" && session.ragManual && session.status;
  const statusM = useSetSessionStatus(clinicianId);
  const ragM = useSetSessionRag(clinicianId);
  const saving = statusM.isPending || ragM.isPending;
  const needsReason = kind === "rag" || ["missed", "cancelled"].includes(value);

  const save = async () => {
    const why = reason.trim() || undefined;
    const saved = kind === "rag"
      ? await attempt(ragM.mutateAsync({ sessionId: session._id, data: { ragStatus: value, reason: why } }), "RAG status changed", "The change was not saved")
      : await attempt(statusM.mutateAsync({ sessionId: session._id, data: { status: value, statusReason: why, ...(byHand && resetRag && { resetRag }) } }), "Session marked", "The change was not saved");
    if (saved) onClose();
  };

  return (
    <ModalShell
      title={`${kind === "rag" ? "Change the RAG status" : "Mark the session"}: ${sessionTitle(session)}`}
      onClose={onClose}
      footer={
        <>
          <Btn variant="ghost" onClick={onClose} cls="flex-1">Cancel</Btn>
          <Btn onClick={save} disabled={saving || !value || (needsReason && !reason.trim())} cls="flex-1">{saving ? <Spinner /> : <Check size={14} />} Save</Btn>
        </>
      }
    >
      <FormField label={kind === "rag" ? "RAG status" : "Status"} value={value} onChange={setValue} options={kind === "rag" ? RAG_COLOURS : statusesFor(session, ukToday())} required />
      <FormField label="Reason" value={reason} onChange={setReason} textarea rows={3} required={needsReason} />
      {byHand ? (
        <label className="flex min-h-11 items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={resetRag} onChange={(e) => setResetRag(e.target.checked)} className="h-4 w-4 shrink-0 accent-blue-600" />
          The RAG status was set by hand and stays. Let it follow the status again
        </label>
      ) : kind === "status" && <p className="text-xs text-slate-600">The RAG status follows: booked is amber, attended is green, missed is red.</p>}
    </ModalShell>
  );
}
