import { useState } from "react";
import { AlertCircle, Check, XCircle } from "lucide-react";
import { ModalShell } from "../ui/ModalShell";
import { Btn, FormField, Spinner } from "../../pages/super-admin/Clinician-Management/panels/shared";

interface ReviewModalProps {
  mode: "approve" | "reject";
  name: string;
  /** false: the document has no expiry date. */
  expirable?: boolean | null;
  dateRequired?: boolean;
  expiryDate?: string | null;
  pending: boolean;
  onApprove: (expiryDate: string | null) => Promise<unknown>;
  onReject: (reason: string) => Promise<unknown>;
  onClose: () => void;
}

/** The decision on a document or certificate: confirm or correct the expiry date, or say why it is rejected. */
export function ReviewModal({ mode, name, expirable, dateRequired = false, expiryDate, pending, onApprove, onReject, onClose }: ReviewModalProps) {
  const [date, setDate] = useState(String(expiryDate ?? "").slice(0, 10));
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const approving = mode === "approve";

  const submit = async () => {
    setError("");
    try {
      await (approving ? onApprove(expirable === false ? null : date || null) : onReject(reason.trim()));
      onClose();
    } catch (e: any) {
      setError(e?.response?.data?.message || "The decision could not be saved. Please try again.");
    }
  };

  return (
    <ModalShell
      title={`${approving ? "Approve" : "Reject"}: ${name}`}
      onClose={onClose}
      footer={
        <>
          <Btn variant="ghost" onClick={onClose} cls="flex-1">Cancel</Btn>
          <Btn
            variant={approving ? "success" : "danger"}
            onClick={submit}
            disabled={pending || (approving ? dateRequired && !date : !reason.trim())}
            cls="flex-1"
          >
            {pending ? <Spinner /> : approving ? <Check size={14} /> : <XCircle size={14} />} {approving ? "Approve" : "Reject"}
          </Btn>
        </>
      }
    >
      {approving && expirable === false && <p className="text-sm text-slate-600">This document has no expiry date.</p>}
      {approving && expirable !== false && (
        <>
          <FormField label="Expiry date" type="date" value={date} onChange={setDate} required={dateRequired} />
          <p className="text-xs text-slate-500 mt-2">Check the date against the document and correct it if it is wrong.</p>
        </>
      )}
      {!approving && (
        <>
          <FormField label="Rejection reason" value={reason} onChange={setReason} textarea rows={4} required />
          <p className="text-xs text-slate-500 mt-2">The clinician sees this reason and receives it by email.</p>
        </>
      )}
      {error && (
        <div className="mt-3 p-3 rounded-xl bg-red-50 border border-red-200 flex items-center gap-2 text-sm text-red-700">
          <AlertCircle size={14} className="shrink-0" /> {error}
        </div>
      )}
    </ModalShell>
  );
}
